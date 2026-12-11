> This updater handles HTTPS/OAuth deployments (state schema 2). Moving an older token-based deployment (schema 1) to schema 2 is a manual cutover; the updater refuses it.

# Optional npm updater (Linux/systemd)

Checks npm `latest`, builds an exact-version image, verifies compatibility, backs up the `auth_directory` (for example your TLS files) and the journal while the API is stopped, and starts the candidate. Three checks must pass: Docker health, the installed version, and a probe run inside the container. The probe sends no credentials. It confirms `/healthz` returns `ok`, `/mcp` refuses an unsigned request with an OAuth challenge, and the OAuth metadata is served. It cannot prove a signed-in client can call tools; check that yourself after an update. On failure it restores the prior image and quarantines the failed version. Backups are local rollback aids, not off-server backups.

Requirements: Docker Compose, Bash 4+, Python 3 + PyYAML, `flock`, systemd. Install this directory in `/opt/obsidian-updater`, edit `config.example.yaml` into `/etc/obsidian-updater.yaml`, and install the service/timer from this directory. Run `sudo /opt/obsidian-updater/update.sh /etc/obsidian-updater.yaml` once before enabling `obsidian-update.timer`.

The timer checks every five minutes with jitter. Disable it before manual maintenance. The final override lives at `state_directory/image.yaml`; include it last in manual Compose commands so they do not accidentally revert an upgrade. Current state-schema compatibility must match (older packages default to schema 1). Schema changes require manual migration; auth/journal state is never automatically restored over newer data.

Rollback after a successful upgrade: stop the timer, inspect the retained backup's `previous-image`, put that exact image in the final override and recreate only the API. Verify health before resuming. If schema/data recovery is required, stop writers and restore a reviewed consistent backup. Clear `failed-version` only after investigating; it deliberately blocks repeated bad upgrades. A release downgraded on npm can also be selected; control the dist-tag as a trusted release channel.

The updater does not upgrade Sync, the tunnel or your identity provider. Test those independently. Automatic updates trust the npm maintainer, registry and container supply chain; provenance does not prove the code is safe. Configuration and backup directories must be administrator-owned and outside the vault. Never commit them.
