// npm may process a successful publish asynchronously. Never republish to retry verification.
import assert from "node:assert/strict";
const version = process.env.VERSION;
assert.match(version ?? "", /^\d{4}\.\d{1,2}\.\d{1,2}(?:-(?:beta|rev)\.\d+)?$/);
const url = `https://registry.npmjs.org/@ma7dev%2fobsidian-mcp/${version}`;
for (let attempt = 1; attempt <= 20; attempt++) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(15000),
    headers: { "Cache-Control": "no-cache" },
  });
  if (response.ok) {
    const pkg = await response.json();
    assert.equal(pkg.version, version);
    assert.ok(pkg.dist?.integrity, "Missing package integrity");
    console.log(`Verified ${pkg.name}@${pkg.version}: ${pkg.dist.integrity}`);
    process.exit(0);
  }
  if (
    response.status !== 404 &&
    response.status !== 429 &&
    response.status < 500
  )
    throw Error(`Registry returned ${response.status}`);
  console.log(
    `Registry processing: attempt ${attempt}/20 (${response.status})`,
  );
  if (attempt < 20) await new Promise((resolve) => setTimeout(resolve, 15000));
}
throw Error(
  "Package is not yet available. Check npm processing; do not blindly republish.",
);
