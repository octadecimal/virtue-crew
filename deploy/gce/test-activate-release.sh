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
bash "$activate" rollback </dev/null
[[ $(cat releases/running) == "$first" && $(readlink releases/previous) == "$second" ]]
deploy "$first"
[[ $(readlink releases/previous) == "$second" ]]
printf 'Activation, failure recovery, and rollback checks passed.\n'
