// Run inside the candidate container. Sends no credentials, so it proves liveness and
// enforced OAuth, not that a signed-in client can call tools.
import assert from "node:assert/strict";
import { request } from "node:https";

const host = ["::", "::1"].includes(process.env.HOST ?? "")
  ? "::1"
  : "127.0.0.1";
const port = Number(process.env.PORT || 18741);

function send(path, method = "GET", body) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host,
        port,
        path,
        method,
        // The certificate names the public host, not loopback.
        rejectUnauthorized: false,
        timeout: 10000,
        headers: body
          ? {
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
            }
          : {},
      },
      async (res) => {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({
          status: res.statusCode,
          headers: res.headers,
          text: Buffer.concat(chunks).toString(),
        });
      },
    );
    req.on("timeout", () => req.destroy(Error("Probe timed out")));
    req.on("error", reject);
    req.end(body);
  });
}

const health = await send("/healthz");
assert.equal(health.status, 200, "healthz must return 200");
assert.equal(JSON.parse(health.text).status, "ok");

const anonymous = await send(
  "/mcp",
  "POST",
  JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover" }),
);
assert.equal(
  anonymous.status,
  401,
  "/mcp must refuse requests without a token",
);
const challenge = anonymous.headers["www-authenticate"] ?? "";
const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
assert.ok(metadataUrl, "401 must carry an OAuth resource_metadata challenge");

const metadata = await send(new URL(metadataUrl).pathname);
assert.equal(metadata.status, 200, "OAuth metadata must be served");
assert.ok(JSON.parse(metadata.text).authorization_servers?.length);
console.log("Liveness and OAuth enforcement checks passed");
