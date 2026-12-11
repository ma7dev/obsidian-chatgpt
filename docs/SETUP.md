# Run your vault server

Use Node.js 24 or newer. Initialize once for either transport:

```sh
npx @ma7dev/obsidian-mcp init --vault /absolute/path/to/vault
```

Initialization creates one read-only YAML configuration. Use `--config` on every
command to select a different instance. Opt into writes only for the folders
you intend the app to use.

| Connection           | Start                                                                       |
| -------------------- | --------------------------------------------------------------------------- |
| Local desktop or CLI | `npx @ma7dev/obsidian-mcp serve --transport stdio`                          |
| Remote client        | Set up [OAuth and TLS](OAUTH.md), then run `npx @ma7dev/obsidian-mcp serve` |

Remote clients must speak MCP `2026-07-28`. Local stdio accepts it and the
older `2025-11-25` handshake that Cursor uses. A local server uses the
current OS account. A remote server requires signed OAuth access tokens.

## Docker

```sh
cp config/server.example.yaml config/server.yaml
sudo install -d -m 700 -o 1000 -g 1000 .state .state/vault .state/sync
docker compose up -d --build vault
```

Before starting, set the OAuth variables from [the deployment guide](OAUTH.md)
and mount `secrets/tls/fullchain.pem` and `secrets/tls/privkey.pem`. UID 1000
needs read access to the certificate, key and config. Keep the key private
and keep all three files outside the vault. Compose binds the TLS service to
host loopback. A reverse proxy or the optional tunnel must use HTTPS to the
origin and verify the certificate and hostname.

## Optional Obsidian Sync

Use a separate server vault. The pinned client is in `deploy/sync/package.json`. Log in interactively; do not put passwords in commands:

```sh
docker compose --profile sync build sync
docker compose --profile sync run --rm sync login
docker compose --profile sync run --rm sync sync-list-remote
docker compose --profile sync run --rm sync sync-setup --vault 'YOUR REMOTE VAULT NAME' --path /vault --device-name vault-server
docker compose --profile sync run --rm sync sync-config --path /vault --mode pull-only --conflict-strategy conflict
docker compose --profile sync up -d sync
docker compose logs --tail=50 sync
```

Choose any Sync exclusions for your own vault. API policy and Sync exclusions are independent; excluded API paths may still exist on disk. Budget storage for attachments. Do not run two Sync processes against the same directory.

## Search by meaning in Docker

Search by meaning is optional. The `embeddings` profile runs llama.cpp in a separate container on CPU. It has no ports open to the outside, a 1 GB memory cap and 2 CPUs by default. Only the vault container can reach it, and only with a key.

```bash
mkdir -p secrets/embeddings .state/models
openssl rand -hex 24 > secrets/embeddings/api-key
chmod 644 secrets/embeddings/api-key
cat >> .env <<'ENV'
EMBEDDINGS_URL=http://embeddings:8080/v1/embeddings
EMBEDDINGS_MODEL=embeddinggemma
EMBEDDINGS_API_KEY_FILE=/run/secrets/embeddings/api-key
ENV
docker compose --profile embeddings up -d embeddings
docker compose up -d --force-recreate vault
```

The first start downloads the model into `.state/models`. Then the vault embeds every visible note once in the background, which can take a few hours on a small server. Searches keep working with word results meanwhile. Change `EMBEDDINGS_THREADS`, `EMBEDDINGS_CPUS` or `EMBEDDINGS_HF_MODEL` in `.env` to trade speed for CPU. To turn it off, remove the three `EMBEDDINGS_` lines, run `docker compose --profile embeddings stop embeddings` and recreate the vault container. See [configuration](CONFIGURATION.md#features-that-use-more-memory-or-cpu) for the `features` switches.

## Test writes and device delivery

Back up first. If using Sync, stop the continuous process before enabling uploads:

```sh
docker compose --profile sync stop sync
docker compose --profile sync run --rm sync sync-config --path /vault --mode bidirectional --conflict-strategy conflict
docker compose --profile sync up -d sync
```

Set `approval_mode: chat`, configure `auto_create_directories`, and set `policy.write: ['Inbox/']` or your chosen test directory in the policy and `approve_existing: true`. Make the capture directory agree with that choice. Recreate the API after replacing mounted files: `docker compose up -d --force-recreate vault`.

Create a harmless capture through the approved client, verify it arrives on another device, edit it there and read it back. Check denied paths, stale revisions, and chat-scoped editing and separate deletion approvals. Verify that another chat cannot reuse a grant and that missing session metadata fails closed. A `saved` response confirms disk persistence, not Sync delivery.

## Backups and upgrades

Back up vault, journal, settings, Keycloak database and Sync state to encrypted off-server storage. Stop writers or use a consistent SQLite backup for the permission journal. Restore into an isolated directory and compare before trusting a backup. No automatic backup or journal-retention service is included.
