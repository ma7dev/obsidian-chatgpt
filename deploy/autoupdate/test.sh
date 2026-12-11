#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/bin" "$root/auth" "$root/journal"
cat > "$root/bin/docker" <<'SH'
#!/bin/bash
set -eu
case "$1" in
 build) exit 0 ;;
 run) if [[ "$*" == *stateSchema* ]]; then echo "${TEST_CANDIDATE_SCHEMA:-1}"; elif [[ "$*" == *package.json* ]]; then echo 2026.12.8; fi ;;
 exec) if [[ "$*" == *stateSchema* ]]; then echo 1; elif [[ "$*" == *--input-type* ]]; then cat >/dev/null; elif [[ -f "$TEST_ROOT/active" && $(cat "$TEST_ROOT/active") == new ]]; then echo 2026.12.8; else echo 2026.12.7; fi ;;
 inspect) if [[ "$*" == *Health* ]]; then echo "$TEST_HEALTH"; else echo sha256:previous; fi ;;
 compose)
  previous_arg=
  for argument in "$@"; do
   if [[ "$previous_arg" == -f && ! -f "$argument" ]]; then echo "Missing Compose file: $argument"; exit 1; fi
   previous_arg=$argument
  done
  if [[ " $* " == *' ps '* ]]; then echo test-container;
  elif [[ " $* " == *' up '* ]]; then
   if grep -q sha256:previous "$TEST_ROOT/state/image.yaml"; then echo old > "$TEST_ROOT/active"; else echo new > "$TEST_ROOT/active"; fi
  fi ;;
 *) exit 1 ;;
esac
SH
cat > "$root/bin/python3" <<'SH'
#!/bin/bash
code=$(cat)
if [[ "$code" == *urllib.request.urlopen* ]]; then echo 2026.12.8; else printf '%s' "$code" | /usr/bin/python3 "$@"; fi
SH
chmod +x "$root/bin/"*
export PATH="$root/bin:$PATH" TEST_ROOT="$root"
printf 'compose_directory: %s\ncompose_files: [compose.yaml]\nservice: vault\nstate_directory: %s/state\nauth_directory: %s/auth\njournal_directory: %s/journal\n' "$root" "$root" "$root" "$root" > "$root/config.yaml"
touch "$root/compose.yaml"
if TEST_CANDIDATE_SCHEMA=2 TEST_HEALTH=healthy bash "$here/update.sh" "$root/config.yaml"; then
  echo 'Expected HTTPS/OAuth rollout to require manual migration'
  exit 1
fi
test ! -e "$root/active"
TEST_HEALTH=healthy bash "$here/update.sh" "$root/config.yaml"
test "$(cat "$root/state/current-version")" = 2026.12.8
TEST_HEALTH=healthy bash "$here/update.sh" "$root/config.yaml" | grep 'Already running'
rm -rf "$root/state" "$root/active"
if TEST_HEALTH=unhealthy bash "$here/update.sh" "$root/config.yaml"; then echo 'Expected failed update'; exit 1; fi
test "$(cat "$root/active")" = old
test "$(cat "$root/state/failed-version")" = 2026.12.8
if TEST_HEALTH=healthy bash "$here/update.sh" "$root/config.yaml"; then echo 'Expected failed-version quarantine'; exit 1; fi
echo 'Updater success, no-op, rollback and failed-version quarantine passed.'
