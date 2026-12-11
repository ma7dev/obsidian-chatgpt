#!/usr/bin/env bash
set -Eeuo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/bin" "$root/source" "$root/compose"
printf 'synthetic recovery note\n' > "$root/source/Test.md"
printf 'disposable-test-password\n' > "$root/password"
chmod 600 "$root/password"
cat > "$root/bin/docker" <<'SH'
#!/usr/bin/env bash
set -eu
printf '%s\n' "$*" >> "$TEST_ROOT/docker.log"
if [[ " $* " == *' ps '* && " $* " == *' vault '* ]]; then echo synthetic-container; fi
SH
chmod +x "$root/bin/docker"
export PATH="$root/bin:$PATH" TEST_ROOT="$root"
python3 - "$root" > "$root/config.yaml" <<'PY'
import sys,yaml
r=sys.argv[1]
print(yaml.safe_dump(dict(repository=r+'/repository',password_file=r+'/password',state_directory=r+'/state',sources=[r+'/source'],compose_directory=r+'/compose',compose_files=['compose.yaml'],stop_services=['vault','sync'])))
PY
for action in init backup verify restore-test retention-preview; do bash "$here/backup.sh" "$root/config.yaml" "$action"; done
restored=$(cat "$root/state/last-restore-test")
cmp "$root/source/Test.md" "$restored$root/source/Test.md"
grep -q 'stop vault$' "$root/docker.log"
grep -q 'start vault$' "$root/docker.log"
if grep -q 'start .*sync' "$root/docker.log"; then echo 'Started a previously stopped service'; exit 1; fi
echo 'Encrypted backup, isolated verified restore, and retention preview passed.'
