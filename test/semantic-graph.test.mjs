import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { createServer } from "../dist/factory.js";
import { Vault } from "../dist/vault.js";
import { indexNotes } from "../dist/note-index.js";
import { embeddingsConfig } from "../dist/semantic.js";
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

async function setup(t, env = {}) {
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
  for (const key of [
    "EMBEDDINGS_URL",
    "EMBEDDINGS_MODEL",
    "EMBEDDINGS_API_KEY_FILE",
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
  const { call, raw, root } = await setup(t, {
    EMBEDDINGS_URL: fake.url,
    EMBEDDINGS_MODEL: "fake-1",
    EMBEDDINGS_API_KEY_FILE: keyFile,
  });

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
  const { call, raw } = await setup(t);
  const keyword = await call("find_notes_tool", { query: "basil" });
  assert.equal(keyword.mode, "keyword");
  for (const [name, args] of [
    ["find_notes_tool", { query: "basil", mode: "semantic" }],
    ["find_notes_tool", { query: "basil", mode: "hybrid" }],
    ["find_similar_notes_tool", { path: "Garden.md" }],
  ]) {
    const r = await raw(name, args);
    assert.ok(r.isError);
    assert.match(r.content[0].text, /EMBEDDINGS_URL/);
  }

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
  for (const env of bad)
    assert.throws(() => embeddingsConfig(env), JSON.stringify(env));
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

  const graph = await call("show_graph_tool", { path: "Cars.md" });
  const names = graph.nodes.map((n) => n.path).sort();
  assert.deepEqual(names, ["Cars.md", "Garden.md"]);
  assert.ok(graph.nodes.every((n) => n.url.startsWith("obsidian://open?")));
  assert.ok(!JSON.stringify(graph).includes("Secret"));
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
