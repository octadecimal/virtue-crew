#!/bin/bash
set -euo pipefail
umask 027

release_pattern='^[0-9a-f]{40}-[1-9][0-9]*$'
command=${SSH_ORIGINAL_COMMAND-}
if [[ $# == 0 && $command == 'activate '* && ${command#activate } =~ $release_pattern ]]; then
  release=${command#activate }
elif [[ $# == 1 && $1 == rollback && -z $command ]]; then
  release=
else
  echo 'Expected activate <commit-sha>-<artifact-id>' >&2
  exit 2
fi

cd releases
exec 9>.deploy.lock
flock --timeout 60 9

read_release_pointer() {
  local pointer=$1 target
  if [[ ! -e $pointer && ! -L $pointer ]]; then return 0; fi
  if ! IFS= read -r -d '' target < <(readlink -z -- "$pointer") ||
     [[ ! $target =~ $release_pattern || ! -d $target || -L $target ]]; then
    echo "Invalid $pointer release pointer" >&2
    return 1
  fi
  printf '%s\n' "$target"
}

if [[ -z $release ]]; then
  current=$(readlink current || true)
  if [[ -n $current && ! $current =~ $release_pattern ]]; then
    echo 'Invalid current release pointer' >&2
    exit 1
  fi
  release=$(readlink previous)
  [[ $release =~ $release_pattern && -d $release ]]
else
  current=$(read_release_pointer current)
  previous=$(read_release_pointer previous)
  for candidate in *; do
    if [[ $candidate =~ $release_pattern && -d $candidate && ! -L $candidate &&
          $candidate != "$current" && $candidate != "$previous" && $candidate != "$release" ]]; then
      rm -rf -- "$candidate"
    fi
  done
fi

stage=$(mktemp -d .incoming.XXXXXXXX)
switched=false
installed=false
committed=false

point() {
  ln -s -- "$2" "$stage/pointer"
  mv -Tf -- "$stage/pointer" "$1"
}

service() {
  sudo -n /usr/bin/systemctl "$1" virtue-crew.service
}

uptime_centiseconds() {
  local uptime
  # Use elapsed VM time so wall-clock changes do not move the deadline.
  uptime=$(cut -d ' ' -f 1 /proc/uptime)
  printf '%s\n' "${uptime/./}"
}

remaining_time() {
  local now remaining
  now=$(uptime_centiseconds)
  remaining=$(( $1 - 10#$now ))
  if (( remaining <= 0 )); then return 1; fi
  if (( remaining > $2 )); then remaining=$2; fi
  printf '%d.%02d\n' "$((remaining / 100))" "$((remaining % 100))"
}

ready() {
  local endpoint=http://127.0.0.1:3081
  local flags=(--fail --silent --noproxy '*')
  local timeout_seconds=120 now deadline budget response
  local last_failure='GET /api/health did not return the expected status'
  now=$(uptime_centiseconds)
  deadline=$(( 10#$now + timeout_seconds * 100 ))
  while budget=$(remaining_time "$deadline" 200); do
    if response=$(curl "${flags[@]}" --max-time "$budget" "$endpoint/api/health") &&
      [[ $response == '{"status":"ok"}' ]]; then
      last_failure='GET / did not return the expected release HTML'
      budget=$(remaining_time "$deadline" 200) || break
      if curl "${flags[@]}" --max-time "$budget" "$endpoint/" |
        timeout "$budget" cmp -s -- "$1/client/dist/index.html" -; then
        return 0
      fi
    else
      last_failure='GET /api/health did not return the expected status'
    fi
    budget=$(remaining_time "$deadline" 100) || break
    sleep "$budget"
  done
  printf 'Release %s readiness timed out after %s seconds. %s.\n' "$1" "$timeout_seconds" "$last_failure" >&2
  return 1
}

cleanup() {
  local status=$?
  trap - EXIT HUP INT TERM
  set +e
  if $switched && ! $committed; then
    status=1
    echo "Release $release failed health verification. Restoring the previous service state." >&2
    if [[ -n $current ]]; then
      rm -f -- "$stage/pointer"
      if ! point current "$current" || ! service restart || ! ready "$current"; then
        echo 'Automatic recovery failed. Inspect virtue-crew.service on the VM.' >&2
        installed=false
      fi
    elif ! service stop || ! rm -f -- current; then
      echo 'First-release cleanup failed. Inspect virtue-crew.service on the VM.' >&2
      installed=false
    fi
  fi
  if $installed && ! $committed; then rm -rf -- "$release"; fi
  rm -rf -- "$stage"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

if [[ $command == 'activate '* ]]; then
  mkdir "$stage/payload"
  tar --extract --gzip --file=- --directory="$stage/payload" --no-same-owner --no-same-permissions
  [[ -f $stage/payload/server/dist/main.js && -f $stage/payload/server/dist/admin.js &&
     -f $stage/payload/client/dist/index.html ]]
  if [[ ! -d $release ]]; then
    mv -T -- "$stage/payload" "$release"
    installed=true
  fi
fi

if [[ $current == "$release" ]]; then
  service restart
  ready "$release"
else
  switched=true
  point current "$release"
  service restart
  ready "$release"
  if [[ -n $current ]]; then point previous "$current"; fi
fi
committed=true
printf 'Serving Virtue Crew release %s\n' "$release"
