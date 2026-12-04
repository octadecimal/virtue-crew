#!/bin/bash
set -euo pipefail

script=$(cd -- "$(dirname -- "$0")" && pwd)/database-backup.sh
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
export VIRTUE_CREW_BACKUP_ROOT="$fixture/host" RUNTIME_DIRECTORY="$fixture/runtime" FAKE_CLOUD="$fixture/cloud"
export BACKUP_PROJECT=fixture-project BACKUP_BUCKET=fixture-bucket BACKUP_WRITER=fixture-writer BACKUP_READER=fixture-reader
export PATH="$fixture/bin:$PATH"
mkdir -p "$fixture/bin" "$RUNTIME_DIRECTORY" "$FAKE_CLOUD/nightly"
data="$VIRTUE_CREW_BACKUP_ROOT/var/lib/virtue-crew"
config="$VIRTUE_CREW_BACKUP_ROOT/etc/virtue-crew"
units="$VIRTUE_CREW_BACKUP_ROOT/etc/systemd/system"
releases="$VIRTUE_CREW_BACKUP_ROOT/opt/virtue-crew/releases"
release=0123456789abcdef0123456789abcdef01234567-42
mkdir -p "$data" "$config" "$units/virtue-crew.service.d" "$releases/$release/server/dist"
ln -s "$release" "$releases/current"
touch "$releases/.deploy.lock" "$releases/$release/server/dist/main.js"
for file in "$config/"{daily.env,egress.nft,root-admin.verifier} "$units/virtue-crew.service" \
  "$units/virtue-crew.service.d/"{60-daily.conf,90-root-admin.conf}; do
  printf 'fixture %s\n' "${file##*/}" > "$file"
done

cat > "$fixture/bin/gcloud" <<'EOF'
#!/bin/bash
set -euo pipefail
[[ $1 == --quiet && $2 == "--project=$BACKUP_PROJECT" && $4 == storage ]]
case "$3 $5" in
  "--impersonate-service-account=$BACKUP_WRITER cp")
    printf 'The gcloud CLI probes destination metadata that the writer cannot read\n' >&2
    exit 1
    ;;
  "--impersonate-service-account=$BACKUP_READER ls")
    [[ $6 == "gs://$BACKUP_BUCKET/nightly/" ]]
    for archive in "$FAKE_CLOUD/nightly/"*.tar.gz; do
      printf 'gs://%s/nightly/%s\n' "$BACKUP_BUCKET" "${archive##*/}"
    done
    ;;
  "--impersonate-service-account=$BACKUP_READER cp")
    [[ $6 == "gs://$BACKUP_BUCKET/nightly/"* ]]
    cp -- "$FAKE_CLOUD/${6#gs://$BACKUP_BUCKET/}" "$7"
    ;;
  *) exit 1 ;;
esac
EOF
cat > "$fixture/bin/node" <<'EOF'
#!/bin/bash
set -euo pipefail
[[ $1 == */backup-cloud.mjs ]]
case $2 in
  upload)
    [[ ${FAIL_UPLOAD:-0} != 1 && $4 == nightly/* ]]
    destination="$FAKE_CLOUD/$4"
    [[ ! -e $destination ]]
    cp -- "$3" "$destination"
    printf 'upload\n' >> "$FAKE_CLOUD/events"
    ;;
  metric) printf '%s metric\n' "$3" >> "$FAKE_CLOUD/events" ;;
  *) exit 1 ;;
esac
EOF
cat > "$fixture/bin/systemd-run" <<'EOF'
#!/bin/bash
set -euo pipefail
options=" $* "
[[ $options == *' DynamicUser=yes '* && $options == *' PrivateNetwork=yes '* && $options == *' ProtectSystem=strict '* ]]
[[ $options == *' InaccessiblePaths=/var/lib/virtue-crew /etc/virtue-crew '* ]]
[[ $options == *' RestrictAddressFamilies=AF_INET '* && $options == *' StandardOutput=null '* && $options == *' StandardError=null '* ]]
for argument in "$@"; do
  case "$argument" in BindPaths=*:*) scratch=${argument#BindPaths=}; scratch=${scratch%%:*} ;; esac
done
[[ $(sqlite3 "$scratch/virtue-crew.sqlite" 'SELECT message FROM messages') == 'committed in WAL' ]]
[[ $(<"$scratch/root-admin.verifier") == 'fixture root-admin.verifier' ]]
[[ $(find "$scratch" -maxdepth 1 -type f | wc -l) == 2 ]]
[[ ${FAIL_DRILL:-0} != 1 ]]
printf 'drill\n' >> "$FAKE_CLOUD/events"
EOF
printf '#!/bin/bash\nexit 0\n' > "$fixture/bin/chgrp"
chmod +x "$fixture/bin/"*

database="$data/virtue-crew.sqlite"
coproc WAL_WRITER { sqlite3 -batch -bail "$database"; }
exec {writer}>&"${WAL_WRITER[1]}" {reader}<&"${WAL_WRITER[0]}"
printf '%s\n' 'PRAGMA journal_mode=WAL;' 'PRAGMA wal_autocheckpoint=0;' \
  'CREATE TABLE messages(message TEXT);' "INSERT INTO messages VALUES ('committed in WAL');" \
  'CREATE TABLE parents(id INTEGER PRIMARY KEY);' 'CREATE TABLE children(parent REFERENCES parents(id));' \
  "SELECT 'ready';" >&"$writer"
while read -r -u "$reader" line && [[ $line != ready ]]; do :; done
[[ $line == ready && -s "$database-wal" ]]

fail() { printf '%s\n' "$*" >&2; exit 1; }
empty_staging() {
  [[ -z $(find "$RUNTIME_DIRECTORY" -mindepth 1 -print -quit) ]] || fail 'Job left sensitive staging behind'
}

bash "$script" backup || fail 'Expected a successful WAL backup upload and success metric'
[[ $(<"$FAKE_CLOUD/events") == $'upload\nbackup metric' ]]
empty_staging
archives=("$FAKE_CLOUD/nightly/"*.tar.gz)
[[ ${#archives[@]} == 1 && ${archives[0]##*/} =~ ^[0-9]{8}T[0-9]{6}Z-[0-9a-f-]{36}\.tar\.gz$ ]]
tar -xOzf "${archives[0]}" virtue-crew.sqlite > "$fixture/restored.sqlite"
[[ $(sqlite3 "$fixture/restored.sqlite" 'SELECT message FROM messages') == 'committed in WAL' ]]
[[ $(tar -xOzf "${archives[0]}" release.txt) == "$release" ]]
[[ $(tar -xOzf "${archives[0]}" config/daily.env) == 'fixture daily.env' ]]
[[ $(tar -xOzf "${archives[0]}" dropins/90-root-admin.conf) == 'fixture 90-root-admin.conf' ]]

: > "$FAKE_CLOUD/events"
if FAIL_UPLOAD=1 bash "$script" backup; then fail 'Failed upload returned success'; fi
[[ ! -s "$FAKE_CLOUD/events" ]]
empty_staging
sqlite3 "$database" 'PRAGMA foreign_keys=OFF; INSERT INTO children VALUES (99);'
if bash "$script" backup; then fail 'Foreign key violation returned success'; fi
[[ ! -s "$FAKE_CLOUD/events" ]]
empty_staging

bash "$script" restore || fail 'Expected the restored WAL backup to pass the isolated drill'
[[ $(<"$FAKE_CLOUD/events") == $'drill\nrestore metric' ]]
empty_staging
: > "$FAKE_CLOUD/events"
if FAIL_DRILL=1 bash "$script" restore; then fail 'Failed health drill returned success'; fi
[[ ! -s "$FAKE_CLOUD/events" ]]
empty_staging

# A newer archive with an unsafe entry must fail before the app or success metric runs.
bad_archive="$FAKE_CLOUD/nightly/29991231T000000Z-00000000-0000-0000-0000-000000000000.tar.gz"
mkdir "$fixture/bad-archive"
tar -xzf "${archives[0]}" -C "$fixture/bad-archive"
mapfile -t members < <(tar -tzf "${archives[0]}")
touch "$fixture/bad-archive/extra.sqlite"
tar -czf "$bad_archive" -C "$fixture/bad-archive" --transform='s|^extra.sqlite$|../escaped.sqlite|' \
  "${members[@]}" extra.sqlite
if output=$(bash "$script" restore 2>&1); then fail 'Unsafe archive returned success'; fi
[[ $output == 'Unexpected backup archive path' ]]
[[ ! -s "$FAKE_CLOUD/events" && ! -e "$RUNTIME_DIRECTORY/escaped.sqlite" ]]
empty_staging

printf '.quit\n' >&"$writer"
printf 'SQLite WAL backup, failure cleanup, and restore tests passed\n'
