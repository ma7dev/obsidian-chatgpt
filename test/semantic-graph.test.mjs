import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { createServer } from "../dist/factory.js";
import { Vault } from "../dist/vault.js";
import { indexNotes } from "../dist/note-index.js";
import { embeddingsConfig, semanticIndex } from "../dist/semantic.js";
import { resolveFeatures } from "../dist/features.js";
import { managedEngine } from "../dist/llama-engine.js";
import { parseSettings, permissionSettings } from "../dist/settings.js";
import { GRAPH_VIEW_MIME, GRAPH_VIEW_URI } from "../dist/graph-view.js";

const policy = {
  version: 1,
  read: ["*"],
  write: ["*"],
  deny: ["Private/"],
  deny_write_names: [],
  auto_create_directories: [],
  approval_mode: "chat",
  missing_chat_approval: "operation",
};

const FILES = {
  "Cars.md": "# Cars\nMy car needs new tires before winter.\n",
  "Garden.md": "# Garden\nTomatoes and basil grow in spring. See [[Cars]].\n",
  "Kitchen.md": "# Kitchen\nBasil pesto recipe with garlic.\n",
  "Private/Secret.md": "# Secret\nMy automobile secret plan. [[Cars]]\n",
};

/** Tiny fake model: words map to fixed axes, with car and automobile sharing one. */
const AXES = [
  "car",
  "tires",
  "winter",
  "basil",
  "garden",
  "spring",
  "pesto",
  "garlic",
];
const SYNONYMS = { automobile: "car", vehicle: "car", herb: "basil" };
function fakeVector(text) {
  const v = new Array(AXES.length + 1).fill(0);
  for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    const axis = AXES.indexOf(SYNONYMS[word] ?? word);
    v[axis === -1 ? AXES.length : axis] += axis === -1 ? 0.05 : 1;
  }
  return v;
}

async function fakeEmbeddings(t) {
  const seen = [];
  const state = { down: false, seen };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (state.down) {
        res.writeHead(503).end();
        return;
      }
      const { model, input } = JSON.parse(body);
      seen.push({ model, input, auth: req.headers.authorization });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: input
            .map((text, index) => ({ index, embedding: fakeVector(text) }))
            .reverse(),
        }),
      );
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  state.url = `http://127.0.0.1:${server.address().port}/v1/embeddings`;
  return state;
}

async function setup(t, env = {}, settings) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "obsidian-semantic-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, "vault");
  for (const [name, content] of Object.entries(FILES)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), content);
  }
  const policyFile = path.join(dir, "policy.json");
  await fs.writeFile(policyFile, JSON.stringify(policy));
  const saved = { ...process.env };
  t.after(() => {
    process.env = saved;
  });
  process.env.VAULT_PATH = root;
  process.env.PLUGIN_JOURNAL_PATH = path.join(dir, "journal");
  process.env.POLICY_PATH = policyFile;
  delete process.env.SETTINGS_PATH;
  if (settings) {
    const file = path.join(dir, "settings.json");
    await fs.writeFile(file, JSON.stringify(settings));
    process.env.SETTINGS_PATH = file;
  }
  for (const key of [
    "EMBEDDINGS_URL",
    "EMBEDDINGS_MODEL",
    "EMBEDDINGS_API_KEY_FILE",
    "LLAMA_SERVER_PATH",
  ])
    delete process.env[key];
  Object.assign(process.env, env);
  const server = createServer("alice", "chat");
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  t.after(() => client.close());
  const raw = (name, args = {}) => client.callTool({ name, arguments: args });
  const call = async (name, args) => {
    const r = await raw(name, args);
    assert.ok(!r.isError, `${name}: ${JSON.stringify(r)}`);
    return JSON.parse(r.content[0].text);
  };
  return { dir, root, client, call, raw };
}

test("search by meaning finds synonyms, blends with keywords and hides denied notes", async (t) => {
  const fake = await fakeEmbeddings(t);
  const keyFile = path.join(os.tmpdir(), `emb-key-${process.pid}`);
  await fs.writeFile(keyFile, "sk-test\n");
  t.after(() => fs.rm(keyFile, { force: true }));
  const { call, raw, root } = await setup(
    t,
    {
      EMBEDDINGS_URL: fake.url,
      EMBEDDINGS_MODEL: "fake-1",
      EMBEDDINGS_API_KEY_FILE: keyFile,
    },
    { features: { semantic: { build: "on_search" } } },
  );

  const meaning = await call("find_notes_tool", {
    query: "automobile",
    mode: "semantic",
  });
  assert.equal(meaning.mode, "semantic");
  assert.equal(meaning.results[0].path, "Cars.md");
  assert.deepEqual(meaning.results[0].matched_by, ["meaning"]);
  assert.equal(meaning.semantic_index.pending, 0);
  assert.equal(meaning.semantic_index.indexed, 3);

  const sent = fake.seen.flatMap((s) => s.input).join("\n");
  assert.doesNotMatch(sent, /secret/i);
  assert.ok(fake.seen.every((s) => s.model === "fake-1"));
  assert.ok(fake.seen.every((s) => s.auth === "Bearer sk-test"));
  for (const r of meaning.results) assert.doesNotMatch(r.path, /Private/);

  const before = fake.seen.length;
  const hybrid = await call("find_notes_tool", { query: "basil herb" });
  assert.equal(hybrid.mode, "hybrid");
  assert.equal(
    fake.seen.length,
    before + 1,
    "unchanged notes are not re-embedded",
  );
  const top = hybrid.results
    .slice(0, 2)
    .map((r) => r.path)
    .sort();
  assert.deepEqual(top, ["Garden.md", "Kitchen.md"]);
  assert.ok(hybrid.results[0].matched_by.includes("keyword"));
  assert.ok(hybrid.results[0].matched_by.includes("meaning"));

  const similar = await call("find_similar_notes_tool", { path: "Garden.md" });
  assert.equal(similar.results[0].path, "Kitchen.md");
  assert.ok(similar.results.every((r) => r.path !== "Garden.md"));
  assert.ok(similar.results.every((r) => !r.path.startsWith("Private/")));
  assert.match(
    JSON.stringify(
      await raw("find_similar_notes_tool", { path: "Private/Secret.md" }),
    ),
    /isError/,
  );

  await fs.writeFile(path.join(root, "Cars.md"), "# Cars\nNow about pesto.\n");
  const changed = fake.seen.length;
  await call("find_notes_tool", { query: "pesto", mode: "semantic" });
  const reembedded = fake.seen.slice(changed).flatMap((s) => s.input);
  assert.ok(reembedded.some((text) => text.includes("Now about pesto")));
  assert.ok(!reembedded.some((text) => text.includes("Tomatoes")));

  await fs.rm(path.join(root, "Kitchen.md"));
  const pruned = await call("find_notes_tool", {
    query: "garlic",
    mode: "semantic",
  });
  assert.ok(pruned.results.every((r) => r.path !== "Kitchen.md"));

  fake.down = true;
  const fallback = await call("find_notes_tool", { query: "basil" });
  assert.equal(fallback.mode, "keyword");
  assert.match(fallback.semantic_error, /503/);
  assert.equal(fallback.results[0].path, "Garden.md");
  const strict = await raw("find_notes_tool", {
    query: "basil",
    mode: "semantic",
  });
  assert.ok(strict.isError);
});

test("search by meaning stays off unless configured, and checks its endpoint", async (t) => {
  const { client, call } = await setup(t);
  const { tools } = await client.listTools();
  assert.ok(!tools.some((tool) => tool.name === "find_similar_notes_tool"));
  const find = tools.find((tool) => tool.name === "find_notes_tool");
  assert.ok(!("mode" in find.inputSchema.properties));
  const keyword = await call("find_notes_tool", { query: "basil" });
  assert.equal(keyword.mode, "keyword");

  assert.equal(embeddingsConfig({}), undefined);
  const bad = [
    {
      EMBEDDINGS_URL: "http://example.com/v1/embeddings",
      EMBEDDINGS_MODEL: "m",
    },
    {
      EMBEDDINGS_URL: "https://u:p@example.com/v1/embeddings",
      EMBEDDINGS_MODEL: "m",
    },
    { EMBEDDINGS_URL: "https://example.com/v1/embeddings" },
    { EMBEDDINGS_MODEL: "m" },
    { EMBEDDINGS_URL: "not a url", EMBEDDINGS_MODEL: "m" },
  ];
  bad.push(
    {
      EMBEDDINGS_URL: "http://172.32.0.1/v1/embeddings",
      EMBEDDINGS_MODEL: "m",
    },
    { EMBEDDINGS_URL: "http://8.8.8.8/v1/embeddings", EMBEDDINGS_MODEL: "m" },
  );
  for (const env of bad)
    assert.throws(() => embeddingsConfig(env), JSON.stringify(env));
  for (const host of [
    "embeddings:8080",
    "10.0.0.2",
    "192.168.1.5",
    "172.20.0.3",
    "[fd00::1]",
    "[::1]",
  ])
    assert.ok(
      embeddingsConfig({
        EMBEDDINGS_URL: `http://${host}/v1/embeddings`,
        EMBEDDINGS_MODEL: "m",
      }),
      host,
    );
  assert.equal(
    embeddingsConfig({
      EMBEDDINGS_URL: "http://localhost:11434/v1/embeddings",
      EMBEDDINGS_MODEL: "m",
    }).model,
    "m",
  );
  assert.equal(
    embeddingsConfig({
      EMBEDDINGS_URL: "https://api.example.com/v1/embeddings",
      EMBEDDINGS_MODEL: "m",
    }).apiKey,
    undefined,
  );
});

test("a new index copies visible, unchanged vectors from another index once", async (t) => {
  const fake = await fakeEmbeddings(t);
  const { dir, root } = await setup(t);
  const config = {
    model: "fake-1",
    endpoint: async () => ({ url: fake.url }),
  };
  const everything = new Vault(root, path.join(dir, "cursor"), {
    ...policy,
    deny: [],
  });
  const cursor = semanticIndex(path.join(dir, "cursor"), config);
  await cursor.refresh(await indexNotes(everything));
  await fs.appendFile(path.join(root, "Kitchen.md"), "Now with lemon.\n");
  fake.seen.length = 0;

  const journal = path.join(dir, "antigravity");
  const narrow = new Vault(root, journal, policy);
  const copied = semanticIndex(
    journal,
    config,
    path.join(dir, "cursor", "embeddings.sqlite"),
  );
  const status = await copied.refresh(await indexNotes(narrow));
  assert.deepEqual(status, { model: "fake-1", indexed: 3, pending: 0 });
  const embedded = fake.seen.flatMap((s) => s.input).join("\n");
  assert.match(embedded, /lemon/);
  assert.doesNotMatch(embedded, /Cars|Garden/);
  const db = new DatabaseSync(path.join(journal, "embeddings.sqlite"));
  const paths = db
    .prepare("SELECT DISTINCT path FROM chunks ORDER BY path")
    .all()
    .map((r) => r.path);
  db.close();
  assert.deepEqual(paths, ["Cars.md", "Garden.md", "Kitchen.md"]);

  const missing = semanticIndex(
    path.join(dir, "fresh"),
    config,
    path.join(dir, "nowhere.sqlite"),
  );
  const fresh = new Vault(root, path.join(dir, "fresh"), policy);
  assert.equal((await missing.refresh(await indexNotes(fresh))).indexed, 3);
});

test("graph view is an MCP App resource and its tool returns only visible notes", async (t) => {
  const { client, call } = await setup(t);
  const { tools } = await client.listTools();
  const graphTool = tools.find((tool) => tool.name === "show_graph_tool");
  assert.equal(graphTool._meta.ui.resourceUri, GRAPH_VIEW_URI);
  assert.equal(graphTool.annotations.readOnlyHint, true);

  const { resources } = await client.listResources();
  const listed = resources.find((r) => r.uri === GRAPH_VIEW_URI);
  assert.equal(listed.mimeType, GRAPH_VIEW_MIME);
  const read = await client.readResource({ uri: GRAPH_VIEW_URI });
  const [page] = read.contents;
  assert.equal(page.mimeType, "text/html;profile=mcp-app");
  assert.match(page.text, /ui\/initialize/);
  assert.match(page.text, /ui\/notifications\/tool-result/);
  assert.doesNotMatch(
    page.text,
    /<script[^>]+src=|https?:\/\/(?!www\.w3\.org)/,
  );
  assert.doesNotMatch(page.text, /innerHTML/);
  assert.match(page.text, /id="q" type="search"/);
  assert.match(page.text, /resolve_note_tool/);

  const graph = await call("show_graph_tool", { path: "Cars.md" });
  const names = graph.nodes.map((n) => n.path).sort();
  assert.deepEqual(names, ["Cars.md", "Garden.md"]);
  assert.ok(graph.nodes.every((n) => n.url.startsWith("obsidian://open?")));
  assert.ok(!JSON.stringify(graph).includes("Secret"));

  const entrypoints = graphTool._meta[
    "com.google.antigravity/ui"
  ].entrypoints.map((e) => e.type);
  assert.deepEqual(entrypoints, ["aux_pane", "global"]);
  const opened = await call("show_graph_tool", {});
  assert.equal(opened.path, "Cars.md");
  assert.ok(!JSON.stringify(opened).includes("Secret"));
});

test("Antigravity plugin is valid and pins this package version", async () => {
  const read = async (file) =>
    JSON.parse(await fs.readFile(new URL(file, import.meta.url), "utf8"));
  const pkg = await read("../package.json");
  const plugin = await read("../antigravity/plugin.json");
  const { mcpServers } = await read("../antigravity/mcp_config.json");
  assert.match(plugin.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.equal(plugin.version, pkg.version);
  assert.equal(plugin.license, pkg.license);
  await fs.access(new URL("../antigravity/" + plugin.logo, import.meta.url));
  const { args } = mcpServers.vault;
  assert.equal(args[args.indexOf("-y") + 1], `${pkg.name}@${pkg.version}`);
  assert.deepEqual(args.slice(-3), ["serve", "--transport", "stdio"]);
});

test("note scan cache rereads changed notes and is kept apart per policy", async (t) => {
  const { dir, root } = await setup(t);
  const open = new Vault(root, path.join(dir, "j1"), policy);
  const first = await indexNotes(open);
  const again = await indexNotes(open);
  assert.equal(
    again.notes.get("Cars.md"),
    first.notes.get("Cars.md"),
    "unchanged note reused",
  );

  await fs.writeFile(
    path.join(root, "Cars.md"),
    "# Cars\nElectric now. [[Kitchen]]\n",
  );
  const changed = await indexNotes(open);
  assert.match(changed.notes.get("Cars.md").content, /Electric/);
  assert.notEqual(
    changed.notes.get("Cars.md").revision,
    first.notes.get("Cars.md").revision,
  );
  assert.equal(changed.notes.get("Garden.md"), first.notes.get("Garden.md"));

  const strict = new Vault(root, path.join(dir, "j2"), {
    ...policy,
    deny: ["Private/", "Garden.md"],
  });
  const narrow = await indexNotes(strict);
  assert.ok(!narrow.notes.has("Garden.md"));
  assert.ok(!narrow.paths.includes("Garden.md"));
  assert.ok(!narrow.notes.has("Private/Secret.md"));

  await fs.rm(path.join(root, "Garden.md"));
  assert.ok(!(await indexNotes(open)).notes.has("Garden.md"));
});

test("presets and switches hide costly tools, and leave approvals alone", async (t) => {
  const light = await setup(t, {}, { features: { preset: "light" } });
  const names = (await light.client.listTools()).tools.map((tool) => tool.name);
  for (const hidden of [
    "find_notes_tool",
    "get_note_neighborhood_tool",
    "show_graph_tool",
    "list_tags_tool",
    "list_tasks_tool",
  ])
    assert.ok(!names.includes(hidden), hidden);
  for (const kept of [
    "search_notes_tool",
    "read_note_tool",
    "get_backlinks_tool",
    "capture_note_tool",
  ])
    assert.ok(names.includes(kept), kept);
  assert.equal(names.length, 28);
  assert.equal((await light.client.listResources()).resources.length, 0);
  await assert.rejects(
    light.raw("find_notes_tool", { query: "basil" }),
    /not found/,
  );

  const noView = await setup(t, {}, { features: { graph_view: false } });
  const noViewNames = (await noView.client.listTools()).tools.map(
    (tool) => tool.name,
  );
  assert.ok(!noViewNames.includes("show_graph_tool"));
  assert.ok(noViewNames.includes("get_note_neighborhood_tool"));
  assert.equal((await noView.client.listResources()).resources.length, 0);

  const base = permissionSettings(parseSettings({}));
  assert.deepEqual(
    permissionSettings(parseSettings({ features: { preset: "light" } })),
    base,
  );
  assert.throws(() => parseSettings({ features: { gpu: true } }));
  assert.throws(() =>
    parseSettings({ features: { semantic: { index_budget_seconds: 999 } } }),
  );
});

test("feature presets resolve to the documented defaults", () => {
  const resolve = (features, env = {}) =>
    resolveFeatures(parseSettings({ features }), env);
  const url = {
    EMBEDDINGS_URL: "http://127.0.0.1:1/v1/embeddings",
    EMBEDDINGS_MODEL: "m",
  };
  assert.deepEqual(resolveFeatures(parseSettings({}), {}), {
    preset: "standard",
    scanCache: true,
    vaultTools: true,
    graphView: true,
  });
  assert.deepEqual(resolve({ preset: "light" }), {
    preset: "light",
    scanCache: false,
    vaultTools: false,
    graphView: false,
  });
  const external = resolve(undefined, url).semantic;
  assert.equal(external.engine, "external");
  assert.equal(external.build, "background");
  assert.equal(external.indexBudgetMs, 0);
  assert.equal(external.model, "m");
  const full = resolve({ preset: "full" }).semantic;
  assert.equal(full.engine, "managed");
  assert.equal(full.model, "ggml-org/embeddinggemma-300M-GGUF");
  assert.equal(full.idleStopMs, 600000);
  assert.ok(full.threads >= 1 && full.threads <= 8);
  assert.equal(
    resolve({ semantic: { build: "on_search" } }, url).semantic.indexBudgetMs,
    10000,
  );
  assert.equal(
    resolve({ semantic: { build: "on_search", index_budget_seconds: 3 } }, url)
      .semantic.indexBudgetMs,
    3000,
  );
  assert.equal(
    resolve({ semantic: { enabled: false } }, url).semantic,
    undefined,
  );
  assert.equal(resolve({ preset: "light" }, url).semantic, undefined);
  assert.throws(() =>
    resolve({ vault_tools: false, semantic: { enabled: true } }, url),
  );
  assert.throws(() =>
    resolve(
      { semantic: { enabled: true, engine: "external" } },
      { EMBEDDINGS_URL: url.EMBEDDINGS_URL },
    ),
  );
});

async function until(check, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw Error("Timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

test("background build embeds the vault once and catches up after edits", async (t) => {
  const fake = await fakeEmbeddings(t);
  const { call, dir, root } = await setup(t, {
    EMBEDDINGS_URL: fake.url,
    EMBEDDINGS_MODEL: "fake-1",
  });
  const embedded = () =>
    new Set(
      fake.seen.flatMap((s) => s.input).map((text) => text.split("\n")[0]),
    );
  await until(() =>
    ["Cars", "Garden", "Kitchen"].every((n) => embedded().has(n)),
  );
  await until(async () => {
    try {
      await fs.access(path.join(dir, "journal", "embeddings-build.lock"));
      return false;
    } catch {
      return true;
    }
  });
  const ready = await call("find_notes_tool", {
    query: "automobile",
    mode: "semantic",
  });
  assert.equal(ready.results[0].path, "Cars.md");
  assert.equal(ready.semantic_index.pending, 0);

  await fs.writeFile(
    path.join(root, "Garden.md"),
    "# Garden\nNow about automobile tires.\n",
  );
  const before = fake.seen.length;
  const stale = await call("find_notes_tool", {
    query: "basil",
    mode: "semantic",
  });
  assert.equal(
    stale.semantic_index.pending,
    1,
    "searches do not embed by default",
  );
  await until(() =>
    fake.seen
      .slice(before)
      .some((s) => s.input.some((x) => x.includes("Now about automobile"))),
  );
});

test("managed engine starts llama-server at low priority with a private key and stops when idle", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fake-llama-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const argsFile = path.join(dir, "args.json");
  const binary = path.join(dir, "llama-server");
  await fs.writeFile(
    binary,
    `#!${process.execPath}
const fs = require("node:fs"), http = require("node:http");
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(args));
const arg = (name) => args[args.indexOf(name) + 1];
const key = fs.readFileSync(arg("--api-key-file"), "utf8").trim();
http.createServer((req, res) => {
  if (req.headers.authorization !== "Bearer " + key) return res.writeHead(401).end();
  if (req.url === "/health") return res.end("{}");
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const { input } = JSON.parse(body);
    res.end(JSON.stringify({ data: input.map((text, index) => ({ index, embedding: [text.includes("car") ? 1 : 0, 1] })) }));
  });
}).listen(Number(arg("--port")), "127.0.0.1");
`,
    { mode: 0o755 },
  );
  const features = {
    preset: "full",
    semantic: {
      engine: "managed",
      model: "/models/test.gguf",
      threads: 2,
      build: "on_search",
      idle_stop_minutes: 1,
    },
  };
  const { call, dir: home } = await setup(
    t,
    { LLAMA_SERVER_PATH: binary },
    { features },
  );
  const journal = path.join(home, "journal");
  t.after(async () => {
    try {
      process.kill(
        JSON.parse(
          await fs.readFile(path.join(journal, "llama-engine.json"), "utf8"),
        ).pid,
      );
    } catch {}
  });

  const found = await call("find_notes_tool", {
    query: "car",
    mode: "semantic",
  });
  assert.equal(found.results[0].path, "Cars.md");
  const args = JSON.parse(await fs.readFile(argsFile, "utf8"));
  const after = (name) => args[args.indexOf(name) + 1];
  assert.equal(after("-m"), "/models/test.gguf");
  assert.equal(after("--prio"), "-1");
  assert.equal(after("--threads"), "2");
  assert.equal(after("--host"), "127.0.0.1");
  assert.ok(args.includes("--embeddings"));
  const key = await fs.readFile(path.join(journal, "llama-engine.key"), "utf8");
  assert.ok(!args.includes(key), "the key is not on the command line");
  assert.equal(
    (await fs.stat(path.join(journal, "llama-engine.key"))).mode & 0o777,
    0o600,
  );
  const state = JSON.parse(
    await fs.readFile(path.join(journal, "llama-engine.json"), "utf8"),
  );
  assert.ok(!("apiKey" in state));
  assert.equal((await fetch(new URL("/health", state.url))).status, 401);

  await call("find_notes_tool", { query: "car", mode: "semantic" });
  const again = JSON.parse(
    await fs.readFile(path.join(journal, "llama-engine.json"), "utf8"),
  );
  assert.equal(again.pid, state.pid, "the running server is reused");

  const engine = managedEngine({
    journal,
    model: "/models/test.gguf",
    threads: 2,
    idleStopMs: 60000,
    binary,
  });
  engine.stopIfIdle();
  process.kill(state.pid, 0);
  const old = new Date(Date.now() - 120000);
  await fs.utimes(path.join(journal, "llama-engine.used"), old, old);
  engine.stopIfIdle();
  await until(() => {
    try {
      process.kill(state.pid, 0);
      return false;
    } catch {
      return true;
    }
  });
  await assert.rejects(fs.access(path.join(journal, "llama-engine.json")));
});

test("a missing llama-server falls back to keyword results with a clear note", async (t) => {
  const features = {
    preset: "full",
    semantic: {
      engine: "managed",
      model: "x.gguf",
      threads: 1,
      build: "manual",
    },
  };
  const { call } = await setup(
    t,
    { LLAMA_SERVER_PATH: "/nonexistent/llama-server" },
    { features },
  );
  const r = await call("find_notes_tool", { query: "basil" });
  assert.equal(r.mode, "keyword");
  assert.match(r.semantic_error, /not installed/);
  assert.ok(["Garden.md", "Kitchen.md"].includes(r.results[0].path));
});
