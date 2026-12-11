# Publishing to npm

GitHub Actions publishes the package when a matching `vYYYY.M.D` or `vYYYY.M.D-beta.N` tag is pushed. It checks version agreement and the changelog, runs the synthetic suite and packaged npx smoke test, then publishes with provenance. All releases use the `latest` dist-tag so installation needs no explicit tag. A preview version remains a preview even when tagged `latest`. Failed runs can be retried from Actions on the same tag, provided that version has not already reached npm.

## One-time npm access

The publisher must own the `@ma7dev` npm scope. For a new package without trusted publishing, add a short-lived granular npm publishing token as the repository Actions secret `NPM_TOKEN`. Grant only the access needed for the new package in that scope, with bypass-2FA enabled for noninteractive CI. Never put a token in Git, an issue, a workflow input or chat.

After the first publish, configure npm trusted publishing in the package settings:

| Field          | Value          |
| -------------- | -------------- |
| Provider       | GitHub Actions |
| Owner          | `ma7dev`       |
| Repository     | `obsidian-mcp` |
| Workflow       | `publish.yml`  |
| Environment    | Leave empty    |
| Allowed action | `npm publish`  |

Remove the GitHub `NPM_TOKEN` secret after configuring OIDC and revoke the bootstrap token after the first successful OIDC release. The workflow grants `id-token: write` and uses a GitHub-hosted runner. Fork owners must change package ownership, repository metadata and the repository check in `scripts/check-release.mjs`, then configure their own publisher.

## Release

1. Set the calendar version consistently, write the changelog, and commit the reviewed source.
2. Run `node scripts/check-release.mjs`, `npm test`, and `npm run test:package`.
3. Push the source branch, then create and push the matching tag, for example `v2026.12.8-beta.1`.
4. Follow **Publish npm** in Actions. Verify the registry version and install the exact published version before announcing success.

Do not move an existing release tag or republish an existing npm version. A new candidate needs a new version. Publishing the package does not establish that ChatGPT UI or device Sync works.

Sources: [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/), [npm granular tokens](https://docs.npmjs.com/creating-and-viewing-access-tokens/).

## Deployment acceptance

- Run Linux updater and backup rehearsal tests with synthetic data.
- Preserve state-schema compatibility for automatic upgrades; incompatible changes require a documented manual migration.
- Verify the installed server version and authenticated health after upgrade. Retain the previous image and consistent state snapshots.
- Install the exact package version on staging and verify HTTPS, OAuth and every required app before production cutover.
- Test connection, capture, read, same-chat edit, cross-chat denial, folder approval and explicit deletion using synthetic notes. Native user prompts must be approved by the user.
- Check another device separately before claiming Sync delivery. Update the support matrix with observed results.
- Keep backup scheduling disabled until the owner chooses a destination and reviews a successful restore.
