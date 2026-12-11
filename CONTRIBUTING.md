# Contributing

Use Node.js 24 or newer and OpenSSL for the disposable TLS fixtures. From the checkout, run:

```sh
npm ci
npm test
npm run test:package
```

The test suite uses disposable vaults and covers modern MCP and verifies legacy HTTP requests are rejected. The package smoke test installs the tarball in a fresh directory to
check what npm users will receive. Use disposable notes and a separate OAuth
client when testing against an issuer.

| Path                           | Responsibility                            |
| ------------------------------ | ----------------------------------------- |
| `src/vault.ts`                 | Note operations, revision checks, journal |
| `src/policy.ts`                | YAML validation and file permissions      |
| `src/factory.ts`               | MCP tools and input schemas               |
| `src/http.ts`, `src/oauth-resource.ts`   | HTTP transport and authentication         |
| `src/settings.ts`, `config/` | Behavior and permission configuration |
| `compose.yaml`, `deploy/sync/` | Portable server deployment                |
| `test/`                        | Synthetic integration and security checks |

Preserve upstream attribution. Do not commit `.env`, tokens, vault contents, logs, journals or personal deployment details. Add meaningful tests for permission or authentication changes. Update setup instructions whenever configuration changes.

Before promoting this preview to a supported release, complete a fresh-machine deployment, CLI onboarding, OAuth expiry and client removal and denied-scope checks, phone/tablet read check, write/Sync round trip, conflict test and isolated backup restore. Record evidence without credentials or note contents. A passing local test suite alone is not that evidence.

## Release versions

Use calendar versions: `YYYY.M.D` (for example, `2026.12.8`). npm requires numeric components without leading zeros. Use the release date in UTC; choose it once when preparing the release, never from the clock at runtime. Preview versions use `YYYY.M.D-beta.N`. Publish releases with the `latest` dist-tag, including previews; clearly disclose preview status in the documentation. Stable releases omit the suffix; make at most one stable release per calendar day. Never overwrite a published version.

Keep `package.json` and the root entries in `package-lock.json` aligned. The server reads its version from package metadata. Update tarball examples and `CHANGELOG.md` in the same change. Leave dependency, configuration-schema and protocol versions unchanged. Calendar versions describe release dates, not compatibility: call out breaking changes and migration steps explicitly in the changelog. Run `npm test` and `npm run test:package` before publishing.

See [npm CD setup and release steps](docs/RELEASING.md).
