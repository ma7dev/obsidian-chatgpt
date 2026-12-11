import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { parse } from "yaml";
const cli = path.resolve("dist/cli.js");

test("CLI initializes a read-only vault without legacy credentials", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cli-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const vault = path.join(dir, "vault"),
    config = path.join(dir, "config.yaml");
  await fs.mkdir(vault);
  const env = {
    ...process.env,
    OAUTH_ISSUER: "",
    OAUTH_RESOURCE: "",
    OAUTH_JWKS_URL: "",
    OAUTH_OWNER_SUBJECT: "",
    OAUTH_CLIENT_IDS: "",
    TLS_CERT_FILE: "",
    TLS_KEY_FILE: "",
  };
  const run = (...args) =>
    spawnSync(process.execPath, [cli, ...args, "--config", config], {
      encoding: "utf8",
      env,
    });
  const initial = run("init", "--vault", vault);
  assert.equal(initial.status, 0, initial.stderr);
  assert.doesNotMatch(initial.stdout, /ovt_/);
  assert.notEqual(run("init", "--vault", vault).status, 0);
  assert.notEqual(run("token", "create").status, 0);
  assert.deepEqual(parse(await fs.readFile(config, "utf8")).policy.write, []);
  await assert.rejects(fs.access(path.join(dir, "state", "auth")), {
    code: "ENOENT",
  });
  const noOAuth = run("serve");
  assert.notEqual(noOAuth.status, 0);
  assert.match(noOAuth.stderr, /complete OAUTH/);
  Object.assign(env, {
    OAUTH_ISSUER: "https://issuer.example",
    OAUTH_RESOURCE: "https://mcp.example/obsidian",
    OAUTH_JWKS_URL: "https://issuer.example/jwks",
    OAUTH_OWNER_SUBJECT: "owner",
    OAUTH_CLIENT_IDS: "fixture",
    TLS_CERT_FILE: path.join(dir, "missing-cert.pem"),
  });
  const partialTls = run("serve");
  assert.notEqual(partialTls.status, 0);
  assert.match(partialTls.stderr, /both TLS_CERT_FILE and TLS_KEY_FILE/);
  delete env.TLS_CERT_FILE;
  const raw = await fs.readFile(config, "utf8");
  await fs.writeFile(config, raw.replace("port: 18741", "port: 19873"));
  const child = spawn(process.execPath, [cli, "serve", "--config", config], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  t.after(() => child.kill("SIGTERM"));
  const stderr = await new Promise((resolve, reject) => {
    let text = "";
    const timer = setTimeout(() => reject(Error("serve did not start")), 5000);
    child.stderr.on("data", (chunk) => {
      text += chunk;
      if (/HTTP listening/.test(text)) {
        clearTimeout(timer);
        resolve(text);
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(Error(`serve exited early: ${code}\n${text}`));
    });
  });
  assert.match(stderr, /plain HTTP/);
  assert.match(stderr, /HTTP listening/);
});
