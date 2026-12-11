import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { startMcp, protocolVersion } from "./fixtures/https-mcp.mjs";

test("HTTPS MCP requires modern framing and an OAuth token for this vault", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "obsidian-https-auth-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const vault = join(dir, "vault");
  const policy = join(dir, "policy.yaml");
  await mkdir(vault);
  await writeFile(join(vault, "Example.md"), "Synthetic note");
  await writeFile(
    policy,
    'version: 1\nread: ["*"]\nwrite: ["*"]\ndeny: ["protected/"]\ndeny_write_names: ["AGENTS.md"]\n',
  );
  const { rpc, send, sign, port, resource, logs, stderr } = await startMcp(
    t,
    dir,
    {
      VAULT_PATH: vault,
      PLUGIN_JOURNAL_PATH: join(dir, "journal"),
      POLICY_PATH: policy,
    },
  );

  await assert.rejects(fetch(`http://127.0.0.1:${port}/mcp`));
  const health = await send("/healthz", { method: "GET" });
  assert.equal(health.status, 200);
  assert.deepEqual(health.json(), { status: "ok" });
  const probe = spawnSync(process.execPath, ["dist/healthcheck.js"], {
    env: { ...process.env, HOST: "0.0.0.0", PORT: String(port) },
    timeout: 10000,
  });
  assert.equal(probe.status, 0);
  const updaterProbe = spawnSync(
    process.execPath,
    ["deploy/autoupdate/probe.mjs"],
    {
      env: { ...process.env, HOST: "0.0.0.0", PORT: String(port) },
      timeout: 15000,
      encoding: "utf8",
    },
  );
  assert.equal(updaterProbe.status, 0, updaterProbe.stderr);
  assert.match(updaterProbe.stdout, /OAuth enforcement checks passed/);
  const metadata = await send(
    "/.well-known/oauth-protected-resource/obsidian",
    { method: "GET" },
  );
  assert.equal(metadata.status, 200);
  assert.equal(metadata.json().resource, resource);
  assert.equal(metadata.headers["cache-control"], "no-store");
  assert.match(metadata.headers["strict-transport-security"], /^max-age=/);
  assert.equal(
    (await send("/mcp", { headers: { Origin: "https://untrusted.example" } }))
      .status,
    403,
  );

  const rejected = await rpc("ovt_" + "A".repeat(43), "server/discover");
  assert.equal(rejected.status, 401);
  assert.match(rejected.headers["www-authenticate"], /resource_metadata=/);
  for (const claims of [
    { aud: "https://another.example/mcp" },
    { exp: 1 },
    { scope: "unrelated" },
    { azp: "unapproved" },
  ])
    assert.equal(
      (await rpc(await sign(claims), "server/discover")).status,
      401,
    );

  const ro = await sign({ scope: "obsidian.read" });
  const rw = await sign();
  const legacy = await rpc(
    ro,
    "initialize",
    {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "old", version: "1" },
    },
    "2025-11-25",
  );
  assert.ok(
    legacy.json().error,
    "Legacy initialization must fail even with a valid OAuth token",
  );
  const discover = await rpc(ro, "server/discover");
  assert.equal(discover.headers["cache-control"], "no-store");
  assert.ok(discover.json().result.supportedVersions.includes(protocolVersion));

  const call = async (token, name, args) =>
    (await rpc(token, "tools/call", { name, arguments: args })).json().result;
  const read = await call(ro, "read_note_tool", { path: "Example.md" });
  assert.equal(read.structuredContent.content, "Synthetic note");
  const note = { title: "New", content: "test", request_id: "modern-new" };
  const denied = await call(ro, "capture_note_tool", note);
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /reading only/);
  assert.deepEqual(await readdir(vault), ["Example.md"]);
  assert.equal(
    (await call(rw, "capture_note_tool", { ...note, directory: "protected" }))
      .isError,
    true,
  );
  assert.equal((await call(rw, "capture_note_tool", note)).isError, undefined);

  await new Promise((resolve) => setTimeout(resolve, 100));
  const raw = stderr();
  for (const secret of ["Synthetic note", "Example.md", "protected", "test"])
    assert.ok(!raw.includes(secret), `log leaked ${secret}`);
  const entries = logs();
  assert.ok(!entries.some((e) => e.route === "healthz"));
  assert.ok(
    entries.some(
      (e) => e.event === "http" && e.status === 401 && e.auth === "invalid",
    ),
  );
  assert.ok(
    entries.some(
      (e) =>
        e.event === "http" &&
        e.tool === "read_note_tool" &&
        e.scope === "read" &&
        e.status === 200,
    ),
  );
  const tools = entries.filter((e) => e.event === "tool");
  assert.deepEqual(
    tools.map((e) => [e.tool, e.outcome]),
    [
      ["read_note_tool", "ok"],
      ["capture_note_tool", "error"],
      ["capture_note_tool", "error"],
      ["capture_note_tool", "ok"],
    ],
  );
  assert.ok(
    tools.every(
      (e) => /^[a-f0-9]{12}$/.test(e.actor) && typeof e.ms === "number",
    ),
  );
});
