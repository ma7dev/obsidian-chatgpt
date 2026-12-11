#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
config=${1:?Usage: update.sh /path/update.yaml}
script_dir=$(cd -- "$(dirname -- "$0")" && pwd)
# YAML is data, never sourced as shell commands. Reject unknown keys and line breaks.
parsed=$(python3 - "$config" <<'PY'
import sys,yaml
c=yaml.safe_load(open(sys.argv[1]))
keys={'compose_directory','compose_files','service','state_directory','auth_directory','journal_directory'}
assert isinstance(c,dict) and set(c)==keys, 'Invalid updater configuration'
assert isinstance(c['compose_files'],list) and c['compose_files'], 'Missing compose files'
values=[c[k] for k in ['compose_directory','service','state_directory','auth_directory','journal_directory']]+c['compose_files']
assert all(isinstance(v,str) and v and '\n' not in v and '\r' not in v for v in values), 'Invalid config value'
assert all(c[k].startswith('/') for k in ['compose_directory','state_directory','auth_directory','journal_directory']), 'Absolute paths required'
print('\n'.join(values))
PY
)
mapfile -t cfg <<< "$parsed"
cd -- "${cfg[0]}"
service=${cfg[1]}; state=${cfg[2]}; auth=${cfg[3]}; journal=${cfg[4]}
mkdir -p "$state"
exec 9>"$state/update.lock"
flock -n 9 || exit 0
compose=(docker compose)
for f in "${cfg[@]:5}"; do compose+=(-f "$f"); done
override="$state/image.yaml"
if [[ -f $override ]]; then compose+=(-f "$override"); fi
container=$("${compose[@]}" ps -q "$service")
[[ -n $container ]] || { echo 'Service is not running; refusing automatic recovery'; exit 1; }
version=$(python3 - <<'PY'
import json,re,urllib.request
with urllib.request.urlopen('https://registry.npmjs.org/@ma7dev%2fobsidian-mcp/latest',timeout=30) as r: v=json.load(r)['version']
assert re.fullmatch(r'\d{4}\.\d{1,2}\.\d{1,2}(?:-(?:beta|rev)\.\d+)?',v), 'Unexpected version'
print(v)
PY
)
current=$(docker exec "$container" node -p 'require("./package.json").version')
if [[ $current == "$version" ]]; then echo "Already running $version"; exit 0; fi
if [[ -f "$state/failed-version" && $(cat "$state/failed-version") == "$version" ]]; then
  echo "Version $version previously failed; operator review required"; exit 1
fi
image="obsidian-npm:$version"
echo "Preparing $current -> $version"
docker build --build-arg "VERSION=$version" -t "$image" "$script_dir"
installed=$(docker run --rm --network none "$image" node -p 'require("./package.json").version')
[[ $installed == "$version" ]] || { echo 'Installed version mismatch'; exit 1; }
docker run --rm --network none "$image" node dist/cli.js --help >/dev/null
candidate_schema=$(docker run --rm --network none "$image" node -p 'require("./package.json").obsidianMcp?.stateSchema ?? 1')
current_schema=$(docker exec "$container" node -p 'require("./package.json").obsidianMcp?.stateSchema ?? 1')
[[ $candidate_schema == "$current_schema" ]] || { echo 'State compatibility changed; manual migration required'; exit 1; }
[[ $candidate_schema == 2 ]] || { echo "Only HTTPS/OAuth (state schema 2) deployments update automatically; migrate manually first"; exit 1; }
previous=$(docker inspect "$container" --format '{{.Image}}')
backup="$state/backups/$(date -u +%Y%m%dT%H%M%SZ)-$version"
mkdir -p "$backup"
printf '%s\n' "$previous" > "$backup/previous-image"
[[ ! -f $override ]] || cp "$override" "$backup/image.yaml"
write_override() {
  python3 - "$service" "$1" > "$override.tmp" <<'PY'
import sys,yaml
print(yaml.safe_dump({'services':{sys.argv[1]:{'image':sys.argv[2]}}}))
PY
  mv "$override.tmp" "$override"
}
# Add the final override if it did not exist at startup.
if [[ ! -f $override ]]; then
  write_override "$previous"
  compose+=(-f "$override")
fi
rollback() {
  result=$?
  trap - ERR INT TERM
  echo "Update failed; restoring image $previous"
  write_override "$previous"
  "${compose[@]}" up -d --no-build --no-deps --force-recreate "$service" || true
  printf '%s\n' "$version" > "$state/failed-version"
  echo "Previous image requested. Inspect service health and available snapshots in $backup before recovery."
  [[ $result != 0 ]] || result=1
  exit "$result"
}
trap rollback ERR INT TERM
"${compose[@]}" stop "$service"
tar -czf "$backup/auth.tar.gz" -C "$auth" .
tar -czf "$backup/journal.tar.gz" -C "$journal" .
mkdir -p "$backup/compose"
for f in "${cfg[@]:5}"; do cp -- "$f" "$backup/compose/$(basename "$f")"; done
write_override "$image"
"${compose[@]}" up -d --no-build --no-deps --force-recreate "$service"
container=$("${compose[@]}" ps -q "$service")
healthy=false
for ((i=0;i<36;i++)); do
  status=$(docker inspect "$container" --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}')
  if [[ $status == healthy ]]; then healthy=true; break; fi
  [[ $status != unhealthy && $status != missing ]] || break
  sleep 5
done
[[ $healthy == true ]]
[[ $(docker exec "$container" node -p 'require("./package.json").version') == "$version" ]]
docker exec -i "$container" node --input-type=module < "$script_dir/probe.mjs"
trap - ERR INT TERM
printf '%s\n' "$version" > "$state/current-version"
echo "Updated to $version; healthy. Previous image and auth snapshot retained in $backup"
