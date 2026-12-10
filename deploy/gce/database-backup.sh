#!/bin/bash
set -euo pipefail
umask 077
export LC_ALL=C

fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# == 1 && ( $1 == backup || $1 == restore ) ]] || fail 'Expected backup or restore'
: "${BACKUP_PROJECT:?}" "${BACKUP_BUCKET:?}" "${BACKUP_WRITER:?}" "${BACKUP_READER:?}"

scripts=$(cd -- "$(dirname -- "$0")" && pwd)
host_root=${VIRTUE_CREW_BACKUP_ROOT:-}
database="$host_root/var/lib/virtue-crew/virtue-crew.sqlite"
config="$host_root/etc/virtue-crew"
units="$host_root/etc/systemd/system"
releases="$host_root/opt/virtue-crew/releases"
cloud_prefix="gs://$BACKUP_BUCKET/nightly/"
archive_pattern='^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tar\.gz$'
release_pattern='^[0-9a-f]{40}-[1-9][0-9]*$'
dropin_pattern='^dropins/[a-zA-Z0-9_.-]+\.conf$'
config_files=(daily.env egress.nft root-admin.verifier)
required_members=(virtue-crew.sqlite release.txt virtue-crew.service "${config_files[@]/#/config/}")

work=$(mktemp -d "${RUNTIME_DIRECTORY:?}/work.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
trap 'exit 1' INT TERM
export CLOUDSDK_CONFIG="$work/gcloud"
archive="$work/bundle.tar.gz"

storage() {
  local account=$1
  shift
  gcloud --quiet --project="$BACKUP_PROJECT" --impersonate-service-account="$account" storage "$@"
}

validate_database() {
  local snapshot=$1 integrity foreign_keys
  integrity=$(sqlite3 -batch -bail -readonly "$snapshot" 'PRAGMA integrity_check;' 2>/dev/null) &&
    [[ $integrity == ok ]] || fail 'SQLite integrity check failed'
  foreign_keys=$(sqlite3 -batch -bail -readonly "$snapshot" 'PRAGMA foreign_key_check;' 2>/dev/null) &&
    [[ -z $foreign_keys ]] || fail 'SQLite foreign key check failed'
}

lock_release() {
  # The deploy activator takes an exclusive lock while it changes the release pointer.
  exec 9<"$releases/.deploy.lock"
  flock -s -w 60 9 || fail 'Could not lock the app release'
  release=$(readlink -- "$releases/current") && [[ $release =~ $release_pattern &&
    ! -L $releases/$release && -f $releases/$release/server/dist/main.js ]] || fail 'Invalid app release pointer'
}

backup() {
  local file name
  local -a members=("${required_members[@]}")
  mkdir -p "$work/bundle/"{config,dropins}
  cd -- "$work/bundle"
  lock_release
  sqlite3 -batch -bail -readonly -cmd '.timeout 5000' "$database" '.backup virtue-crew.sqlite' 2>/dev/null ||
    fail 'SQLite online backup failed'
  printf '%s\n' "$release" > release.txt
  install -m 0600 -- "$units/virtue-crew.service" virtue-crew.service
  for file in "${config_files[@]}"; do install -m 0600 -- "$config/$file" "config/$file"; done
  shopt -s nullglob
  for file in "$units/virtue-crew.service.d/"*.conf; do
    name="dropins/${file##*/}"
    [[ $name =~ $dropin_pattern ]] || fail 'Unexpected app unit drop-in name'
    install -m 0600 -- "$file" "$name"
    members+=("$name")
  done
  exec 9<&-

  validate_database virtue-crew.sqlite
  tar -czf "$archive" -- "${members[@]}"
  name="$(date -u +%Y%m%dT%H%M%SZ)-$(</proc/sys/kernel/random/uuid).tar.gz"
  node "$scripts/backup-cloud.mjs" upload "$archive" "nightly/$name"
  printf 'Uploaded %s\n' "$cloud_prefix$name"
  node "$scripts/backup-cloud.mjs" metric backup
}

unpack_archive() {
  local listing mode owner size day time name
  local -A members=()
  listing=$(tar -tvzf "$archive" --numeric-owner --quoting-style=escape --absolute-names 2>/dev/null) ||
    fail 'Could not read the backup archive'
  while read -r mode owner size day time name; do
    [[ $mode == -* ]] || fail 'Unexpected backup archive entry type'
    case $name in
      virtue-crew.sqlite|release.txt|virtue-crew.service|config/daily.env|config/egress.nft|config/root-admin.verifier) ;;
      *) [[ $name =~ $dropin_pattern ]] || fail 'Unexpected backup archive path' ;;
    esac
    [[ -z ${members[$name]+present} ]] || fail 'Duplicate backup archive entry'
    members["$name"]=1
  done <<< "$listing"
  for name in "${required_members[@]}"; do
    [[ ${members[$name]-} ]] || fail 'Missing a required backup archive entry'
  done
  tar -xzf "$archive" --no-same-owner --no-same-permissions -C "$work/bundle"
  [[ $(<"$work/bundle/release.txt") =~ $release_pattern ]] || fail 'Invalid archived release identity'
}

restore() {
  local objects object name latest= scratch="$work/drill" mount=/tmp/virtue-crew-restore
  objects=$(storage "$BACKUP_READER" ls "$cloud_prefix") || fail 'Could not list backup archives'
  while IFS= read -r object; do
    name=${object#"$cloud_prefix"}
    if [[ $name =~ $archive_pattern && $name > $latest ]]; then latest=$name; fi
  done <<< "$objects"
  [[ -n $latest ]] || fail 'No backup archive found under nightly/'
  # gcloud verifies the downloaded bytes against the object's Cloud Storage checksum.
  storage "$BACKUP_READER" cp "$cloud_prefix$latest" "$archive"
  mkdir "$work/bundle" "$scratch"
  unpack_archive
  validate_database "$work/bundle/virtue-crew.sqlite"
  mv -- "$work/bundle/virtue-crew.sqlite" "$work/bundle/config/root-admin.verifier" "$scratch/"
  chgrp virtue-crew "$scratch" "$scratch/"{virtue-crew.sqlite,root-admin.verifier}
  chmod 0770 "$scratch"
  chmod 0660 "$scratch/virtue-crew.sqlite"
  chmod 0640 "$scratch/root-admin.verifier"

  lock_release
  systemd-run --quiet --wait --collect --setenv=NODE_ENV=production \
    -p DynamicUser=yes -p SupplementaryGroups=virtue-crew -p UMask=0077 \
    -p PrivateNetwork=yes -p RestrictAddressFamilies=AF_INET -p ProtectSystem=strict \
    -p PrivateTmp=yes -p PrivateDevices=yes -p ProtectHome=yes -p ProtectProc=invisible -p NoNewPrivileges=yes \
    -p 'InaccessiblePaths=/var/lib/virtue-crew /etc/virtue-crew -/var/lib/medspread -/etc/medspread' \
    -p "BindPaths=$scratch:$mount" -p "ReadWritePaths=$mount" -p RuntimeMaxSec=120 \
    -p StandardOutput=null -p StandardError=null \
    "$(command -v node)" "$scripts/restore-health.mjs" "$releases/$release/server/dist/main.js" "$mount" ||
    fail 'Isolated app restore check failed'
  exec 9<&-
  printf 'Verified %s with app release %s\n' "$cloud_prefix$latest" "$release"
  node "$scripts/backup-cloud.mjs" metric restore
}

"$1"
