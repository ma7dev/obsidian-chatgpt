import assert from "node:assert/strict";
import { readFileSync, appendFileSync } from "node:fs";
const json = (name) => JSON.parse(readFileSync(name, "utf8"));
const pkg = json("package.json");
const version = pkg.version;
const match =
  /^(\d{4})\.([1-9]|1[0-2])\.([1-9]|[12]\d|3[01])(?:-(?:beta|rev)\.([1-9]\d*))?$/.exec(
    version,
  );
assert.ok(match, "Expected YYYY.M.D or YYYY.M.D-rev.N (or legacy beta.N)");
const [, year, month, day, beta] = match;
const date = new Date(Date.UTC(+year, +month - 1, +day));
assert.equal(date.getUTCMonth() + 1, +month, "Invalid calendar date");
assert.equal(json("package-lock.json").version, version);
assert.equal(json("package-lock.json").packages[""].version, version);
assert.ok(
  readFileSync("CHANGELOG.md", "utf8").includes(`## ${version} —`),
  "Missing changelog entry",
);
if (process.env.GITHUB_ACTIONS === "true") {
  assert.equal(
    process.env.GITHUB_REF,
    `refs/tags/v${version}`,
    "Publish must run on the matching release tag",
  );
  assert.equal(
    process.env.GITHUB_REPOSITORY,
    "ma7dev/obsidian-mcp",
    "Unexpected publishing repository",
  );
}
const distTag = "latest";
if (process.env.GITHUB_OUTPUT)
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `version=${version}\ndist_tag=${distTag}\n`,
  );
console.log(`Release ${version}; npm dist-tag ${distTag}`);
