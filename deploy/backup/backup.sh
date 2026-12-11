#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
config=${1:?Usage: backup.sh config.yaml init|backup|verify|restore-test|retention-preview}
action=${2:?Missing action}
parsed=$(python3 - "$config" <<'PY'
import sys,yaml
c=yaml.safe_load(open(sys.argv[1]))
keys={'repository','password_file','state_directory','sources','compose_directory','compose_files','stop_services'}
assert isinstance(c,dict) and set(c)==keys,'Unexpected configuration'
for k in ['sources','compose_files','stop_services']: assert isinstance(c[k],list) and c[k],k
v=[c[k] for k in ['repository','password_file','state_directory','compose_directory']]
v+= [str(len(c['sources']))]+c['sources']+[str(len(c['compose_files']))]+c['compose_files']+c['stop_services']
assert all(isinstance(x,str) and x and '\n' not in x and '\r' not in x for x in v),'Invalid value'
assert all(c[k].startswith('/') for k in ['password_file','state_directory','compose_directory']),'Absolute paths required'
assert all(x.startswith('/') for x in c['sources']),'Absolute sources required'
print('\n'.join(v))
PY
)
mapfile -t values <<< "$parsed"
export RESTIC_REPOSITORY=${values[0]} RESTIC_PASSWORD_FILE=${values[1]}
state=${values[2]}; cd -- "${values[3]}"
n=${values[4]}; sources=("${values[@]:5:n}"); index=$((5+n)); n=${values[index]}; index=$((index+1)); files=("${values[@]:index:n}"); index=$((index+n)); services=("${values[@]:index}")
mkdir -p "$state"
exec 9>"$state/backup.lock"; flock -n 9 || exit 0
compose=(docker compose); for f in "${files[@]}"; do compose+=(-f "$f"); done
case "$action" in
 init) restic init ;;
 backup)
   running=()
   for service in "${services[@]}"; do [[ -z $("${compose[@]}" ps --status running -q "$service") ]] || running+=("$service"); done
   resume() { if ((${#running[@]})); then "${compose[@]}" start "${running[@]}"; fi; }
   trap resume EXIT
   if ((${#running[@]})); then "${compose[@]}" stop "${running[@]}"; fi
   restic backup --tag obsidian -- "${sources[@]}"
   ;;
 verify) restic check --read-data ;;
 restore-test)
   target=$(mktemp -d "$state/restore-test.XXXXXX")
   restic check --read-data
   restic restore latest --tag obsidian --target "$target" --verify
   printf '%s\n' "$target" > "$state/last-restore-test"
   echo "Verified isolated restore at $target. Inspect it before removing it; never start Sync there."
   ;;
 retention-preview) restic forget --tag obsidian --keep-weekly 8 --keep-monthly 12 --dry-run ;;
 *) echo 'Unknown action; no automatic retention deletion is provided'; exit 1 ;;
esac
