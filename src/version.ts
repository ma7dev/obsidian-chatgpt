import { readFileSync } from "node:fs";
// Resolve from the installed package, never from the caller's working directory.
const pkg = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
export const packageInfo: { name: string; version: string } = Object.freeze({
  name: pkg.name,
  version: pkg.version,
});
