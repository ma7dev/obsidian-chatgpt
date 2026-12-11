// Run inside the candidate container. Never print the temporary token.
import assert from "node:assert/strict";
const { TokenStore } = await import(process.cwd() + "/dist/token-store.js");
const store = new TokenStore(process.env.AUTH_STATE_PATH);
const issued = store.issue("Automatic upgrade health check", "read", 1);
try {
  const response = await fetch(
    `http://127.0.0.1:${process.env.PORT || 18741}/mcp`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${issued.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_health_tool", arguments: {} },
      }),
      signal: AbortSignal.timeout(10000),
    },
  );
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.ok(!data.result.isError);
  assert.equal(data.result.structuredContent.status, "healthy");
  console.log("Authenticated application health check passed");
} finally {
  store.revoke(issued.id);
  store.db.close();
}
