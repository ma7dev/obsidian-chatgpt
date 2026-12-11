# Encrypted backups and restore rehearsal

This is an opt-in operator command, not an enabled schedule. Requires Linux, restic, Bash 4+, Python 3 + PyYAML, flock and Docker Compose. Restic encrypts repository data; keep its password separately in a password manager and in the configured administrator-only file. Losing both password copies makes the backup unusable.

Choose a repository supported by restic, including an already-authenticated `rclone:` remote for Google Drive. Configure rclone interactively outside Git. Do not put tokens/passwords in YAML, commands, URLs, or chat. Include vault, journal/SQLite, token database, Sync credentials/state, policy/config and deployment definitions in `sources`. Stop every local writer during backup; other devices may continue working but changes not yet synced to this server are not in its snapshot.

```sh
./backup.sh /etc/obsidian-backup/config.yaml init
./backup.sh /etc/obsidian-backup/config.yaml backup
./backup.sh /etc/obsidian-backup/config.yaml verify
./backup.sh /etc/obsidian-backup/config.yaml restore-test
./backup.sh /etc/obsidian-backup/config.yaml retention-preview
```

The restore command checks repository data and restores into a new isolated directory, verifies restored content, and preserves it for inspection. It never overwrites the live vault or starts a second Sync client. Only previously running services are restarted after backup, including on failures. Exclude backup repositories and restore-test directories from the backup sources to avoid recursion. Disable the updater during backups and restore operations; they must not race for Compose ownership.

Suggested future policy: weekly backups with eight weekly and twelve monthly retention buckets. This does not create missing monthly snapshots. Retention is preview-only: after a verified restore and owner review, an administrator can explicitly run the matching `restic forget --keep-weekly 8 --keep-monthly 12 --tag obsidian --prune`. No deletion, schedule, destination, or credentials are configured automatically.
