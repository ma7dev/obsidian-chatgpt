import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { createHash } from "node:crypto";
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

  const basePolicy =
    'version: 1\nread: ["*"]\nwrite: ["*"]\ndeny: ["protected/"]\ndeny_write_names: ["AGENTS.md"]\n';
  await writeFile(policy, basePolicy + "write_access: policy\n");
  const byPolicy = { ...note, request_id: "policy-decides" };
  assert.equal(
    (await call(ro, "capture_note_tool", byPolicy)).isError,
    undefined,
  );
  assert.equal(
    (
      await call(ro, "capture_note_tool", {
        ...byPolicy,
        request_id: "policy-denied",
        directory: "protected",
      })
    ).isError,
    true,
  );
  await writeFile(
    policy,
    basePolicy.replace('write: ["*"]', "write: []") + "write_access: policy\n",
  );
  const noWrites = await call(ro, "capture_note_tool", {
    ...note,
    request_id: "policy-read-only",
  });
  assert.equal(noWrites.isError, true);
  await writeFile(policy, basePolicy);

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
      ["capture_note_tool", "ok"],
      ["capture_note_tool", "error"],
      ["capture_note_tool", "error"],
    ],
  );
  assert.ok(
    tools.every(
      (e) => /^[a-f0-9]{12}$/.test(e.actor) && typeof e.ms === "number",
    ),
  );
});

test("HTTPS confirmation page accepts only a fresh owner sign-in for one delete", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "obsidian-https-approve-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const vault = join(dir, "vault");
  const policy = join(dir, "policy.yaml");
  const secretFile = join(dir, "approval-secret");
  await mkdir(vault);
  await writeFile(join(vault, "Doomed.md"), "Synthetic doomed note");
  await writeFile(secretFile, "approval-secret\n");
  const ntfyTokenFile = join(dir, "ntfy-token");
  await writeFile(ntfyTokenFile, "ntfy-token\n");
  await writeFile(
    policy,
    'version: 1\nread: ["*"]\nwrite: ["*"]\ndeny: []\ndeny_write_names: []\napproval_mode: chat\nmissing_chat_approval: operation\n',
  );
  const { rpc, send, sign, resource, idp, stderr } = await startMcp(t, dir, {
    VAULT_PATH: vault,
    PLUGIN_JOURNAL_PATH: join(dir, "journal"),
    POLICY_PATH: policy,
    OAUTH_APPROVAL_CLIENT_ID: "approval",
    OAUTH_APPROVAL_CLIENT_SECRET_FILE: secretFile,
    NTFY_URL: "fixture",
    NTFY_TOKEN_FILE: ntfyTokenFile,
  });
  const rw = await sign();
  const call = async (name, args) =>
    (await rpc(rw, "tools/call", { name, arguments: args })).json().result;
  const remove = async () => {
    const { revision } = (await call("read_note_tool", { path: "Doomed.md" }))
      .structuredContent;
    return call("delete_note_tool", {
      path: "Doomed.md",
      expected_revision: revision,
    });
  };
  const pending = (await remove()).structuredContent;
  assert.equal(pending.status, "approval_required");
  const id = pending.approval_id;
  assert.equal(pending.confirmation_url, `${resource}/approve/${id}`);
  assert.equal((await remove()).structuredContent.approval_id, id);
  for (let i = 0; i < 50 && !idp.notifications.length; i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(idp.notifications.length, 1);
  const [notice] = idp.notifications;
  assert.equal(notice.headers.click, pending.confirmation_url);
  assert.equal(notice.headers.authorization, "Bearer ntfy-token");
  assert.match(notice.body, /A delete in your vault is waiting/);
  assert.ok(!notice.body.includes("Doomed"));
  assert.equal(
    (
      await send("/obsidian", {
        method: "GET",
        headers: { Authorization: `Bearer ${rw}` },
      })
    ).status,
    405,
  );
  const refused = await call("approve_operation_tool", {
    approval_id: id,
    approve: true,
  });
  assert.equal(refused.isError, true);

  assert.equal((await send("/approve/nope", { method: "GET" })).status, 404);
  assert.equal(
    (await send(`/approve/${"f".repeat(64)}`, { method: "GET" })).status,
    404,
  );
  const login = async () => {
    const r = await send(`/obsidian/approve/${id}`, { method: "GET" });
    assert.equal(r.status, 302);
    const location = new URL(r.headers.location);
    idp.nonce = location.searchParams.get("nonce");
    return {
      location,
      state: location.searchParams.get("state"),
      setCookie: r.headers["set-cookie"][0],
      cookie: r.headers["set-cookie"][0].split(";")[0],
    };
  };
  const callback = (state, cookie) =>
    send(`/approve/callback?code=fixture-code&state=${state}`, {
      method: "GET",
      headers: cookie ? { Cookie: cookie } : {},
    });

  const first = await login();
  assert.equal(first.location.pathname, "/auth");
  assert.equal(first.location.searchParams.get("client_id"), "approval");
  assert.equal(
    first.location.searchParams.get("redirect_uri"),
    `${resource}/approve/callback`,
  );
  assert.equal(first.location.searchParams.get("prompt"), "login");
  assert.equal(
    first.location.searchParams.get("code_challenge_method"),
    "S256",
  );
  assert.match(first.setCookie, /Path=\/obsidian\/approve;/);
  assert.match(first.setCookie, /Secure; HttpOnly; SameSite=Lax/);
  assert.equal(
    (await callback(first.state, "__Secure-obsidian_login=wrong")).status,
    400,
  );
  assert.equal((await callback(first.state, first.cookie)).status, 400);
  assert.equal(idp.tokenRequests.length, 0);

  const now = Math.floor(Date.now() / 1000);
  for (const claims of [
    { sub: "intruder" },
    { auth_time: now - 600 },
    { nonce: "replayed" },
    { aud: "fixture" },
  ]) {
    idp.claims = claims;
    const attempt = await login();
    assert.equal((await callback(attempt.state, attempt.cookie)).status, 403);
  }
  idp.claims = {};

  const confirmPage = async () => {
    const attempt = await login();
    const page = await callback(attempt.state, attempt.cookie);
    assert.equal(page.status, 200);
    return {
      page,
      token: /name="token" value="([^"]+)"/.exec(page.text())[1],
      cookie: page.headers["set-cookie"]
        .find((c) => c.startsWith("__Secure-obsidian_confirm="))
        .split(";")[0],
      challenge: attempt.location.searchParams.get("code_challenge"),
    };
  };
  const decide = (token, headers) =>
    send(`/approve/${id}`, {
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        ...headers,
      },
      body: `token=${token}&decision=confirm`,
    });

  const missingCookie = await confirmPage();
  assert.match(missingCookie.page.text(), /Delete &quot;Doomed.md&quot;\?/);
  assert.match(
    missingCookie.page.headers["content-security-policy"],
    /frame-ancestors 'none'/,
  );
  assert.equal(missingCookie.page.headers["x-frame-options"], "DENY");
  const tokenRequest = idp.tokenRequests.at(-1);
  assert.equal(
    tokenRequest.authorization,
    `Basic ${Buffer.from("approval:approval-secret").toString("base64")}`,
  );
  assert.equal(
    createHash("sha256")
      .update(tokenRequest.form.get("code_verifier"))
      .digest("base64url"),
    missingCookie.challenge,
  );
  assert.equal(
    (
      await decide(missingCookie.token, {
        Origin: "https://untrusted.example",
        Cookie: missingCookie.cookie,
      })
    ).status,
    403,
  );
  assert.equal(
    (await decide(missingCookie.token, { Cookie: missingCookie.cookie }))
      .status,
    403,
  );
  assert.equal(
    (await decide(missingCookie.token, { Origin: "https://mcp.example" }))
      .status,
    400,
  );
  assert.equal((await remove()).structuredContent.status, "approval_required");

  const valid = await confirmPage();
  const headers = { Origin: "https://mcp.example", Cookie: valid.cookie };
  const done = await decide(valid.token, headers);
  assert.equal(done.status, 200);
  assert.match(done.text(), /Confirmed/);
  assert.equal((await decide(valid.token, headers)).status, 400);
  assert.equal((await remove()).structuredContent.deleted, true);
  assert.deepEqual(await readdir(vault), []);
  assert.equal(idp.notifications.length, 1);
  assert.equal((await send(`/approve/${id}`, { method: "GET" })).status, 404);
  for (const secret of [
    id,
    "Doomed.md",
    "approval-secret",
    "fixture-code",
    "ntfy-token",
  ])
    assert.ok(!stderr().includes(secret), `log leaked ${secret}`);
});
