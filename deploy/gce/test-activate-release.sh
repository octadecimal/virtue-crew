#!/bin/bash
set -euo pipefail

activate=$(realpath "$(dirname "$0")/activate-release.sh")
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
mkdir -p releases bin payload/server/dist payload/client/dist
touch payload/server/dist/main.js payload/server/dist/admin.js
export PATH="$tmp/bin:$PATH"
printf '100000\n' > releases/clock
cat > bin/clock-functions <<'EOF'
centiseconds() {
  local whole=${1%%.*} fraction=00
  if [[ $1 == *.* ]]; then fraction=${1#*.}00; fi
  printf '%s\n' "$((10#$whole * 100 + 10#${fraction:0:2}))"
}

advance_clock() {
  printf '%s\n' "$(( $(cat clock) + $1 ))" > clock
}
EOF
cat > bin/sudo <<'EOF'
#!/bin/bash
set -eu
[[ $# == 4 && $1 == -n && $2 == /usr/bin/systemctl && $4 == virtue-crew.service ]]
case $3 in
  restart)
    readlink current > running
    cat clock > started
    ;;
  stop) rm -f running ;;
  *) exit 1 ;;
esac
EOF
cat > bin/curl <<'EOF'
#!/bin/bash
set -eu
source "${0%/*}/clock-functions"
running=$(cat running)
endpoint=${!#}
while [[ $1 != --max-time ]]; do shift; done
budget=$(centiseconds "$2")
if [[ -f slow && $running == "$(cat slow)" ]] && (( $(cat clock) - $(cat started) < 6400 )); then
  exit 7
fi
if [[ $running == "$(cat fail)" ]]; then
  # Charge for the health response as well when testing the HTML deadline.
  duration=180
  if [[ -f fail-html ]]; then
    case $endpoint in
      */api/health) duration=25 ;;
      */) duration=190 ;;
    esac
  fi
  if (( budget < duration )); then advance_clock "$budget"; exit 28; fi
  advance_clock "$duration"
  if [[ ! -f fail-html || $endpoint == */ ]]; then
    printf 'private response body'
    exit 0
  fi
fi
case $endpoint in
  http://127.0.0.1:3081/api/health) printf '{"status":"ok"}' ;;
  http://127.0.0.1:3081/) cat "$running/client/dist/index.html" ;;
  *) exit 1 ;;
esac
EOF
cat > bin/sleep <<'EOF'
#!/bin/bash
set -eu
source "${0%/*}/clock-functions"
advance_clock "$(centiseconds "$1")"
EOF
cat > bin/cut <<'EOF'
#!/bin/bash
set -eu
if [[ ${!#} != /proc/uptime ]]; then exec /usr/bin/cut "$@"; fi
now=$(cat clock)
printf '%d.%02d\n' "$((now / 100))" "$((now % 100))"
EOF
cat > bin/tar <<'EOF'
#!/bin/bash
set -eu
if [[ $1 == --extract && -f check-pruned && -e $(cat check-pruned) ]]; then
  echo 'Obsolete release still present before extraction' >&2
  exit 1
fi
exec /usr/bin/tar "$@"
EOF
chmod +x bin/*

deploy() {
  printf '%s\n' "$1" > payload/client/dist/index.html
  tar -czf release.tar.gz -C payload .
  SSH_ORIGINAL_COMMAND="activate $1" bash "$activate" < release.tar.gz
}

first=1111111111111111111111111111111111111111-101
second=2222222222222222222222222222222222222222-102
bad=3333333333333333333333333333333333333333-103
if SSH_ORIGINAL_COMMAND="activate ../../bad" bash "$activate" </dev/null; then exit 1; fi
printf '%s\n' "$bad" > releases/fail
if deploy "$bad" > timeout 2>&1; then exit 1; fi
[[ ! -e releases/running && ! -L releases/current && ! -e releases/$bad ]]
first_timeout=$(( $(cat releases/clock) - $(cat releases/started) ))

printf '%s\n' "$first" > releases/slow
deploy "$first" || { echo 'Activation rejected a release that becomes ready after 64 seconds' >&2; exit 1; }
[[ $(( $(cat releases/clock) - $(cat releases/started) )) == 6400 ]]

[[ $first_timeout == 12000 ]]
[[ $(<timeout) == *"$bad"*'120 seconds'*'/api/health'* ]]
[[ $(<timeout) != *'private response body'* ]]

deploy "$second"
[[ $(cat releases/running) == "$second" && $(readlink releases/previous) == "$first" ]]
printf '%s\n' "$second" > releases/slow
touch releases/fail-html
before=$(cat releases/clock)
if deploy "$bad" > timeout 2>&1; then exit 1; fi
[[ $(( $(cat releases/started) - before )) == 12000 ]]
[[ $(( $(cat releases/clock) - $(cat releases/started) )) == 6400 ]]
[[ $(<timeout) == *"$bad"*'120 seconds'*'HTML'* ]]
[[ $(<timeout) != *'private response body'* ]]
[[ $(cat releases/running) == "$second" && $(readlink releases/current) == "$second" ]]
[[ $(readlink releases/previous) == "$first" && ! -e releases/$bad ]]

if SSH_ORIGINAL_COMMAND=rollback bash "$activate" </dev/null; then exit 1; fi
stale=4444444444444444444444444444444444444444-104
incoming=5555555555555555555555555555555555555555-105
keep_link=6666666666666666666666666666666666666666-106
keep_file=7777777777777777777777777777777777777777-107
mkdir -p "releases/$stale" releases/operator-data "releases/$stale.backup"
cp -R "releases/$first" "releases/$incoming"
touch "releases/$incoming/installed" "releases/$keep_file"
ln -s operator-data "releases/$keep_link"
printf '%s\n' "$first" > releases/slow
bash "$activate" rollback </dev/null
[[ $(( $(cat releases/clock) - $(cat releases/started) )) == 6400 ]]
[[ $(cat releases/running) == "$first" && $(readlink releases/previous) == "$second" ]]
[[ -d releases/$stale ]]
rm -- releases/slow

ln -sfn -- "$first"$'\n' releases/current
if deploy "$incoming"; then echo 'Accepted a malformed current pointer' >&2; exit 1; fi
[[ -d releases/$stale ]]
ln -sfn -- "$first" releases/current
rm -- releases/previous
touch releases/previous
if deploy "$incoming"; then echo 'Accepted a regular file as the previous pointer' >&2; exit 1; fi
[[ -d releases/$stale ]]
rm -- releases/previous
ln -s -- "$second" releases/previous

printf '%s\n' "$stale" > releases/check-pruned
deploy "$incoming"
[[ -f releases/$incoming/installed && ! -e releases/$stale ]]
[[ $(readlink releases/current) == "$incoming" && $(readlink releases/previous) == "$first" ]]
[[ -d releases/$first && -d releases/$second ]]
[[ -d releases/operator-data && -d releases/$stale.backup && -L releases/$keep_link && -f releases/$keep_file ]]
printf '%s\n' "$second" > releases/check-pruned
deploy "$first"
[[ ! -e releases/$second && $(readlink releases/previous) == "$incoming" ]]
deploy "$first"
[[ $(readlink releases/previous) == "$incoming" ]]
printf 'Activation, failure recovery, and rollback checks passed.\n'
