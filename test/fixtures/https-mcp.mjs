import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, request } from "node:https";
import { once } from "node:events";
import { join } from "node:path";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

export const protocolVersion = "2026-07-28";

export async function startMcp(
  t,
  dir,
  env,
  { command = process.execPath, args = ["dist/http.js"], cwd } = {},
) {
  const certPath = join(dir, "fixture-cert.pem");
  const keyPath = join(dir, "fixture-key.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      keyPath,
      "-out",
      certPath,
    ],
    { stdio: "ignore" },
  );
  const cert = readFileSync(certPath);
  const key = readFileSync(keyPath);
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "fixture", alg: "ES256" };
  const idp = { tokenRequests: [], claims: {}, notifications: [] };
  const keys = createServer({ cert, key }, async (req, res) => {
    const json = (value) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.url === "/.well-known/openid-configuration")
      return json({
        issuer,
        authorization_endpoint: `${issuer}/auth`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
      });
    if (req.url === "/ntfy") {
      let body = "";
      for await (const chunk of req) body += chunk;
      idp.notifications.push({ headers: req.headers, body });
      return json({});
    }
    if (req.url === "/token") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const form = new URLSearchParams(body);
      idp.tokenRequests.push({
        authorization: req.headers.authorization,
        form,
      });
      const now = Math.floor(Date.now() / 1000);
      return json({
        id_token: await new SignJWT({
          iss: issuer,
          aud: "approval",
          sub: "owner",
          nonce: idp.nonce,
          auth_time: now,
          iat: now,
          exp: now + 60,
          ...idp.claims,
        })
          .setProtectedHeader({ alg: "ES256", kid: jwk.kid })
          .sign(privateKey),
      });
    }
    json({ keys: [jwk] });
  });
  keys.listen(0, "127.0.0.1");
  await once(keys, "listening");
  t.after(() => keys.close());
  const issuer = `https://127.0.0.1:${keys.address().port}`;
  const resource = "https://mcp.example/obsidian";
  const child = spawn(command, args, {
    cwd,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: "0",
      TLS_CERT_FILE: certPath,
      TLS_KEY_FILE: keyPath,
      NODE_EXTRA_CA_CERTS: certPath,
      OAUTH_ISSUER: issuer,
      OAUTH_JWKS_URL: issuer + "/jwks",
      OAUTH_RESOURCE: resource,
      OAUTH_OWNER_SUBJECT: "owner",
      OAUTH_CLIENT_IDS: "fixture",
      ...env,
      ...(env.NTFY_URL === "fixture" && { NTFY_URL: `${issuer}/ntfy` }),
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      return exited;
    }
  });
  let stderr = "";
  const logs = () =>
    stderr
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line));
  const port = await new Promise((resolve, reject) => {
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      const match = /HTTPS listening on [\d.]+:(\d+)/.exec(stderr);
      if (match) resolve(Number(match[1]));
    });
    child.once("error", reject);
    child.once("exit", () => reject(Error(stderr)));
  });
  const sign = (claims = {}) =>
    new SignJWT({
      iss: issuer,
      aud: resource,
      sub: "owner",
      azp: "fixture",
      exp: Math.floor(Date.now() / 1000) + 60,
      scope: "obsidian.read obsidian.write",
      ...claims,
    })
      .setProtectedHeader({ alg: "ES256", kid: jwk.kid })
      .sign(privateKey);
  const send = (urlPath, { method = "POST", headers = {}, body } = {}) =>
    new Promise((resolve, reject) => {
      const req = request(
        `https://127.0.0.1:${port}${urlPath}`,
        { method, headers, ca: cert },
        async (res) => {
          const chunks = [];
          try {
            for await (const chunk of res) chunks.push(chunk);
            const data = Buffer.concat(chunks).toString();
            resolve({
              status: res.statusCode,
              headers: res.headers,
              json: () => JSON.parse(data),
              text: () => data,
            });
          } catch (error) {
            reject(error);
          }
        },
      );
      req.on("error", reject);
      req.setTimeout(8000, () =>
        req.destroy(Error("HTTPS fixture request timed out")),
      );
      req.end(body);
    });
  const rpc = (token, method, params = {}, version = protocolVersion) =>
    send("/mcp", {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": version,
        ...(version === protocolVersion && {
          "Mcp-Method": method,
          ...(params.name && { "Mcp-Name": params.name }),
        }),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params:
          version === protocolVersion
            ? {
                ...params,
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": version,
                  "io.modelcontextprotocol/clientCapabilities": {},
                },
              }
            : params,
      }),
    });
  return {
    sign,
    send,
    rpc,
    port,
    resource,
    logs,
    idp,
    stderr: () => stderr,
  };
}
