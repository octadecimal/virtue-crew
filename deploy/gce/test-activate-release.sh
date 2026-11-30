#!/bin/bash
set -euo pipefail

activate=$(realpath "$(dirname "$0")/activate-release.sh")
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
mkdir -p releases bin payload/server/dist payload/client/dist
touch payload/server/dist/main.js payload/server/dist/admin.js
export PATH="$tmp/bin:$PATH"
cat > bin/sudo <<'EOF'
#!/bin/bash
set -eu
[[ $# == 4 && $1 == -n && $2 == /usr/bin/systemctl && $4 == virtue-crew.service ]]
case $3 in
  restart) readlink current > running ;;
  stop) rm -f running ;;
  *) exit 1 ;;
esac
EOF
cat > bin/curl <<'EOF'
#!/bin/bash
set -eu
running=$(cat running)
if [[ -f fail && $running == "$(cat fail)" ]]; then exit 22; fi
case ${!#} in
  http://127.0.0.1:3081/api/health) printf '{"status":"ok"}' ;;
  http://127.0.0.1:3081/) cat "$running/client/dist/index.html" ;;
  *) exit 1 ;;
esac
EOF
cat > bin/sleep <<'EOF'
#!/bin/bash
exit 0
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
if deploy "$bad"; then exit 1; fi
[[ ! -e releases/running && ! -L releases/current && ! -e releases/$bad ]]

deploy "$first"
deploy "$second"
[[ $(cat releases/running) == "$second" && $(readlink releases/previous) == "$first" ]]
if deploy "$bad"; then exit 1; fi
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
bash "$activate" rollback </dev/null
[[ $(cat releases/running) == "$first" && $(readlink releases/previous) == "$second" ]]
[[ -d releases/$stale ]]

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
