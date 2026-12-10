# Deploy Virtue Crew on the shared GCE VM

Recovery update (December 2026): `medspread-dev` now hosts only Virtue Crew. Its name, network, and reserved address remain for deployment compatibility; do not treat them as disposable Medspread resources. The replacement VM has deletion protection enabled and uses `virtue-crew-runtime@medspread-pixel-f5d8ca.iam.gserviceaccount.com` for backup impersonation and monitoring. Historical Medspread setup instructions below apply only to installations that still share a host.

CI builds on Linux x64 with Node.js 24. It runs the unit tests and a Playwright restart test against the extracted production archive. A successful master push publishes that archive. When deployment is enabled, the job downloads it by artifact ID, checks that its commit is still current master, and streams it through IAP to the VM. The VM selects a release in `/opt/virtue-crew/releases` and keeps SQLite in `/var/lib/virtue-crew` across deploys and reboots.

## One-time GCP and GitHub setup

1. Create a dedicated Google service account and a dedicated GitHub OIDC provider in a separate workload identity pool. Map `google.subject=assertion.sub` and `attribute.repository_id=assertion.repository_id`. Find the numeric IDs with `gh api repos/octadecimal/virtue-crew --jq '[.id, .owner.id]'`. Restrict the provider with this condition, substituting the IDs.

   ```cel
   assertion.repository_id == 'REPO_ID' &&
   assertion.repository_owner_id == 'OWNER_ID' &&
   assertion.ref == 'refs/heads/master' &&
   assertion.event_name == 'push' &&
   assertion.workflow_ref == 'octadecimal/virtue-crew/.github/workflows/ci.yml@refs/heads/master' &&
   assertion.environment == 'production'
   ```

2. On the service account grant `roles/iam.workloadIdentityUser` to `principalSet://iam.googleapis.com/projects/POOL_PROJECT_NUMBER/locations/global/workloadIdentityPools/POOL_ID/attribute.repository_id/REPO_ID`. On the shared VM grant the service account `roles/iap.tunnelResourceAccessor` with `destination.port == 22`. For tunnel discovery grant a project custom role with `compute.instances.get` and `compute.instances.list`. Use the existing IAP SSH ingress from `35.235.240.0/20`. The deploy service account requires no instance metadata write, OS Login, or Medspread IAM grants. [Google Cloud guidance for WIF](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines) and [IAP](https://docs.cloud.google.com/iap/docs/using-tcp-forwarding).
3. Create a GitHub environment named `production`, limited to the master branch. Add the following environment variables and secret. The SSH key is a dedicated Ed25519 key with an empty passphrase for unattended use. WIF authenticates the IAP tunnel and the key authenticates the restricted Linux account inside it. Pin the VM host key using the public key from `/etc/ssh/ssh_host_ed25519_key.pub` obtained through a trusted operator session.

   | Name | Value |
   | --- | --- |
   | `VIRTUE_CREW_GCP_PROJECT` | GCP project ID |
   | `VIRTUE_CREW_GCP_ZONE` | Shared VM zone |
   | `VIRTUE_CREW_GCP_VM` | Shared VM name |
   | `VIRTUE_CREW_GCP_WIF_PROVIDER` | `projects/POOL_PROJECT_NUMBER/locations/global/workloadIdentityPools/POOL_ID/providers/PROVIDER_ID` |
   | `VIRTUE_CREW_GCP_DEPLOY_SERVICE_ACCOUNT` | Dedicated deploy service account email |
   | `VIRTUE_CREW_SSH_KNOWN_HOST` | `virtue-crew-gce ssh-ed25519 BASE64_HOST_PUBLIC_KEY` |
   | `VIRTUE_CREW_SSH_PRIVATE_KEY` | GitHub environment secret with the dedicated private key |

## One-time VM setup

Use an existing operator session. Check `uname -m` for `x86_64`, `/usr/local/bin/node --version` for Node.js 24, and `sudo ss -ltn 'sport = :3081'` for a free listener. Use an Ubuntu 24.04-compatible Linux x64 runtime for the archive's native SQLite module. If the VM runs another distribution, check the archive's native module against its libc and Node runtime before enabling deployment. If port 3081 is in use, choose a free loopback port and update the unit, egress policy, activation check, Caddy snippet, and deployment tests together. Verify the release filesystem has enough free space and inodes to unpack a release alongside the retained releases. Check the existing SSH configuration accepts local public keys scoped by `Match User` and leaves Medspread SSH working.

Run these commands from the reviewed `deploy/gce` directory on the VM. Substitute the generated public key path.

```sh
sudo useradd --system --user-group --home-dir /var/lib/virtue-crew --shell /usr/sbin/nologin virtue-crew
sudo useradd --system --user-group --home-dir /opt/virtue-crew --shell /bin/sh virtue-crew-deploy
sudo install -d -o root -g root -m 0755 /opt/virtue-crew /usr/local/libexec
sudo install -d -o virtue-crew-deploy -g virtue-crew -m 2750 /opt/virtue-crew/releases
sudo install -d -o virtue-crew -g virtue-crew -m 0700 /var/lib/virtue-crew
sudo install -o root -g root -m 0644 activate-release.sh /usr/local/libexec/virtue-crew-activate
sudo install -d -o root -g virtue-crew -m 0750 /etc/virtue-crew
sudo /usr/sbin/nft -c -f egress.nft
sudo install -o root -g root -m 0644 egress.nft /etc/virtue-crew/egress.nft
sudo install -o root -g root -m 0644 virtue-crew.service /etc/systemd/system/virtue-crew.service
sudo visudo -cf sudoers
sudo install -o root -g root -m 0440 sudoers /etc/sudoers.d/virtue-crew
sed 's/^/from="35.235.240.0\/20",restrict /' /path/to/virtue-crew-deploy.pub \
  | sudo tee /etc/ssh/virtue-crew-deploy.keys >/dev/null
sudo chown root:root /etc/ssh/virtue-crew-deploy.keys
sudo chmod 0644 /etc/ssh/virtue-crew-deploy.keys
sudo install -o root -g root -m 0644 sshd.conf /etc/ssh/sshd_config.d/90-virtue-crew.conf
sudo sshd -t
sudo sshd -T -C user=virtue-crew-deploy,host=localhost,addr=35.235.240.1
sudo systemctl reload ssh
sudo systemctl daemon-reload
sudo systemctl enable virtue-crew.service
```

Before reloading SSH, verify the effective configuration shows the force command, dedicated authorized keys file, and disabled forwarding and TTY. If the VM uses a different SSH include or service name, use its existing layout. Keep the operator session open while testing a second session. The deploy key must reject shell commands, SFTP, and port forwarding. Confirm `sudo -l -U virtue-crew-deploy` grants only the two listed Virtue Crew service actions and that the user cannot read `/var/lib/medspread`, `/etc/medspread/hosted-dev.env`, or `/var/lib/virtue-crew`. Use dedicated ownership and groups for Medspread's private data and credentials. The service itself runs as `virtue-crew`.

To enable [Google sign-in](../../docs/operations.md#enable-google-sign-in), set `GOOGLE_CLIENT_ID` to the public Web application OAuth client ID in a systemd drop-in for `virtue-crew.service`. Apply it with the normal service reload and restart. The existing public HTTPS egress rule covers requests for Google’s verification keys.

Point the `www.virtue-crew.com` DNS record at the shared VM's existing public address. Back up the active Caddy config and append `virtue-crew.caddy` as a second site block in the active Caddyfile, or import it through an existing site include. Preserve Medspread's site and the existing global options. Validate using the same environment as the live Caddy service. On the Medspread layout, use the following commands.

```sh
sudo systemd-run --wait --pipe -p EnvironmentFile=/etc/medspread/caddy.env \
  /usr/bin/caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy
```

Check Medspread's existing HTTPS health after the reload. Caddy manages the Virtue Crew certificate and forwards the HTTPS scheme and public host to the app. Keep 3081 off public ingress.

## First deployment and ongoing operations

Set the **repository variable** `VIRTUE_CREW_DEPLOY_ENABLED=true` after setup. Push an approved change to master or use **Re-run all jobs** on the current master CI run to build and publish a fresh artifact. Check that the deploy job confirms HTTPS health and matches the public HTML to the tested archive. On the VM, `readlink /opt/virtue-crew/releases/current` shows the running release's commit SHA and Actions artifact ID.

To enable verified Android App Links, set `ANDROID_APP_SHA256_FINGERPRINTS` in a `virtue-crew.service` drop-in using `sudo systemctl edit virtue-crew.service`. Use the release app signing certificate fingerprints as documented in [Android release configuration](../../docs/operations.md#android-release-configuration). After restarting the service, verify the [public association endpoint](https://www.virtue-crew.com/.well-known/assetlinks.json) returns JSON directly over HTTPS.

### Install or update browser push egress

The unit requires `/usr/sbin/nft` and uses the `systemd-resolved` stub at `127.0.0.53` in `/etc/resolv.conf`. Its startup command atomically loads the dedicated `ip virtue_crew_egress` table before starting Node. The policy applies to the `virtue-crew` user and allows Caddy replies from port 3081, DNS to the stub, and TCP 443 to public IPv4 addresses. The app validates push provider hostnames separately. Keep the dedicated table in place during host firewall updates. If a host firewall reload replaces the whole ruleset, include the egress policy in that same transaction while the app is running.

On an existing VM, keep an operator copy of the installed unit and egress file if present. From the reviewed `deploy/gce` directory, validate and install both files as root. Complete this update before deploying the push-enabled release. GitHub deployment updates the app release through the deploy user.

```sh
sudo install -d -o root -g virtue-crew -m 0750 /etc/virtue-crew
sudo /usr/sbin/nft -c -f egress.nft
sudo install -o root -g root -m 0644 egress.nft /etc/virtue-crew/egress.nft
sudo install -o root -g root -m 0644 virtue-crew.service /etc/systemd/system/virtue-crew.service
sudo systemctl daemon-reload
sudo systemctl restart virtue-crew.service
sudo /usr/sbin/nft list table ip virtue_crew_egress
curl --fail --show-error http://127.0.0.1:3081/api/health
```

Verify public HTTPS still serves Virtue Crew, then confirm notification delivery with a subscribed browser after the release deploys. To roll back a host policy update, restore the previous unit and its rules file from the operator backup and run `daemon-reload` and `restart` again. When restoring the pre-push unit, delete the dedicated table with `sudo /usr/sbin/nft delete table ip virtue_crew_egress` after the restored unit starts. Release rollback follows the separate steps below.

Run the isolated policy test on an Ubuntu 24.04 or WSL test instance with systemd and nftables available.

```sh
sudo bash deploy/gce/test-egress.sh
```

### Provision or rotate the root admin

Use an operator SSH session after a root-admin-capable release is installed. Choose a long, unique password in a password manager. The CLI reads it without echo and emits the verifier. The config directory is outside the release tree and the SQLite state directory. Only the operator can write it, and the service can read it through its group. Enter a privileged shell with `sudo -s`, then run the following.

```sh
(
  set -eu
  umask 077
  install -d -o root -g virtue-crew -m 0750 /etc/virtue-crew
  next=$(mktemp /etc/virtue-crew/root-admin.verifier.XXXXXX)
  trap 'rm -f -- "$next"' EXIT
  sudo -u virtue-crew /usr/local/bin/node \
    /opt/virtue-crew/releases/current/server/dist/admin.js --root-verifier > "$next"
  test -s "$next"
  chgrp virtue-crew "$next"
  chmod 0640 "$next"
  mv -f -- "$next" /etc/virtue-crew/root-admin.verifier
)
exit
```

On first provisioning, run `sudo systemctl edit virtue-crew.service` and add this drop-in. Keep the verifier and drop-in with the VM's protected configuration backups.

```ini
[Service]
Environment=ROOT_ADMIN_VERIFIER_FILE=/etc/virtue-crew/root-admin.verifier
```

Run `sudo systemctl restart virtue-crew.service` and check `curl --fail http://127.0.0.1:3081/api/health`. Sign in with the root admin username defined in [the root admin module](../../server/src/root-admin.ts) and verify a reload keeps the session. Startup provisions the account on empty or populated SQLite databases. A restart with the same verifier preserves its identity and sessions. To rotate, repeat the verifier replacement and restart with a new password, then verify the old password and existing root sessions are rejected. Keep the verifier out of Git, deployment artifacts, and logs. Use `sudo journalctl -u virtue-crew.service` to inspect startup errors.

After provisioning, use root-admin-capable releases for rollback so the operator credential remains available. Root sign-in is unavailable when the verifier setting is removed. If you later re-enable it, generate a fresh verifier to invalidate any previous root sessions.

### Load the Crew demo

Production releases include **Admin → Developer → Load Crew demo** for the configured root admin. To load it, confirm your current password and choose a separate private password for `demo01` through `demo19`. Loading keeps the root account and profile, clears availability, meetups, links and sessions, and replaces all other members with demo accounts. `demo20` stays inactive. The normal release rollout makes this action available on existing VMs. Demo data is created only when you confirm the action in the app.

### Recover a legacy username collision

If a regular account already uses the reserved root admin username in any casing, provisioning stops with an error. Stop the app and take a SQLite-consistent backup. Confirm the existing row is the legacy account (`root_credential_id IS NULL`) and rename it to an unused username through SQLite, preserving its member ID and related records. Restart with the verifier configured, then confirm the legacy member can use their new username and the operator can sign in as the root admin. Only perform this rename after confirming who owns the legacy account. If ownership is unknown, resolve the account with the operator before restoring its access.

### Database backups and monthly restore checks

The backup runs at the start of every hour in UTC. It uses SQLite's online backup command and checks database integrity and foreign keys before uploading. Each archive contains the snapshot, the app unit and its drop-ins, the root admin verifier, `daily.env`, `egress.nft`, and `release.txt` with the app's commit SHA and Actions artifact ID. Treat archives as production data and credentials. They contain the database's member data, sessions, and push keys as well as private app configuration.

Use a private regional Cloud Storage bucket in `us-central1` with uniform bucket-level access, public access prevention, an age-30-day delete rule, and seven-day soft delete. Lifecycle actions may take time to process. Grant `roles/storage.objectCreator` on the bucket to a dedicated backup writer and `roles/storage.objectViewer` to a separate restore reader. Grant the VM service account `roles/iam.serviceAccountTokenCreator` on those two accounts individually and `roles/monitoring.metricWriter` in the project. The VM needs the Cloud Platform access scope. Keep service-account keys out of this setup. [Cloud Storage lifecycle](https://docs.cloud.google.com/storage/docs/lifecycle), [Cloud Storage soft delete](https://docs.cloud.google.com/storage/docs/soft-delete).

From a reviewed `deploy/gce` directory on the VM, check that `gcloud`, SQLite, and Node.js 24 are available. Give the jobs enough free space under `/run` for several copies of the SQLite database and its archive, including when both jobs run after an outage. Install the job scripts and units as root.

```sh
sudo install -o root -g root -m 0755 database-backup.sh /usr/local/libexec/virtue-crew-database-backup
sudo install -o root -g root -m 0644 backup-cloud.mjs restore-health.mjs /usr/local/libexec/
sudo install -o root -g root -m 0644 virtue-crew-backup.{service,timer} virtue-crew-restore.{service,timer} /etc/systemd/system/
```

On first setup, create `/etc/virtue-crew/backup.env` owned by `root:root` with mode `0600`. The production settings are below.

```ini
BACKUP_PROJECT=medspread-pixel-f5d8ca
BACKUP_BUCKET=virtue-crew-backups-medspread-pixel-f5d8ca
BACKUP_WRITER=virtue-crew-backup-writer@medspread-pixel-f5d8ca.iam.gserviceaccount.com
BACKUP_READER=virtue-crew-backup-reader@medspread-pixel-f5d8ca.iam.gserviceaccount.com
```

Run a backup and the same restore check used by the monthly timer before enabling the schedules. The restore check selects the latest archive under `nightly/`, verifies the downloaded archive and snapshot, and starts the currently installed release against a copy of the backed-up database and verifier. It binds the app to loopback in a private network namespace under an unprivileged user. Production database and configuration paths are inaccessible. The check closes the app after fetching `/api/health` and removes its temporary copy. Both operations run without an app restart.

```sh
sudo systemctl daemon-reload
sudo systemctl start virtue-crew-backup.service
sudo systemctl start virtue-crew-restore.service
sudo journalctl -u virtue-crew-backup.service -u virtue-crew-restore.service --since 'today'
sudo systemctl enable --now virtue-crew-backup.timer virtue-crew-restore.timer
systemctl list-timers 'virtue-crew-*'
```

The restore runs at 05:00 Pacific time on the first of each month. Both timers catch up after downtime. The jobs record Unix timestamps in the `global` Cloud Monitoring resource using the `custom.googleapis.com/virtue_crew/backup_last_success` and `custom.googleapis.com/virtue_crew/restore_last_success` gauges. The backup monitoring policy evaluates every minute and alerts when a two-hour window without a successful backup persists for one hour. It continues to evaluate while the VM is down. Investigate a missing backup by checking the VM, the backup journal, the bucket, and the metric. Check the restore journal and gauge after a monthly drill or after an operator runs a manual drill.

Run `bash deploy/gce/test-database-backup.sh` on Linux with SQLite installed and `node --test deploy/gce/test-backup-cloud.mjs` with Node.js 24. The tests use a disposable WAL database and substitute the remote services and systemd boundary.

### Disaster recovery

1. Keep Virtue Crew closed to public traffic during recovery. On an existing VM, stop `virtue-crew.service` and pause its backup and restore timers. Preserve the original database and any `-wal` and `-shm` sidecars together in private storage before replacing files. Preserve the current app configuration and release pointers for investigation.
2. Choose the newest known-good `nightly/` archive from the bucket with an authorized operator identity. Download it with `gcloud storage cp` into a mode `0700` scratch directory and let the CLI validate the object's checksum. For a soft-deleted object, use the operator's bucket recovery permissions to restore its generation before downloading. [Restore soft-deleted objects](https://docs.cloud.google.com/storage/docs/use-soft-deleted-objects).
3. List entries with `tar -tvzf <archive>` before extracting into a new private directory. Verify the expected regular files `virtue-crew.sqlite`, `release.txt`, `virtue-crew.service`, `config/{daily.env,egress.nft,root-admin.verifier}`, and regular `.conf` files under `dropins/`. Reject duplicate entries, links, and unexpected paths. Extract with `tar --no-same-owner --no-same-permissions` under `umask 077`. Check the extracted database with `sqlite3 -readonly <database> 'PRAGMA integrity_check;'` and `sqlite3 -readonly <database> 'PRAGMA foreign_key_check;'`. Expect `ok` and no rows, respectively.
4. Read `release.txt` to identify the compatible release. Retrieve the corresponding Actions artifact if available. If it expired, check out the recorded commit SHA and build it on Linux x64 with Node.js 24 using that revision's [CI packaging steps](../../.github/workflows/ci.yml). Recreate the VM runtime and exact release using the setup above. Restore the unit and reviewed drop-ins into `/etc/systemd/system`. Install `egress.nft` as `root:root` mode `0644`, `daily.env` as `root:root` mode `0600`, and `root-admin.verifier` as `root:virtue-crew` mode `0640` in `/etc/virtue-crew`. Keep the config directory owned by `root:virtue-crew` mode `0750`. Restore the snapshot as `/var/lib/virtue-crew/virtue-crew.sqlite` owned by `virtue-crew:virtue-crew` with mode `0600`, with no sidecars left over from the previous database. Review and reapply host settings, including Caddy, SSH, and backup identities, separately.
5. Start the recovered release in a restricted environment and verify health and root sign-in. Reapply verified account and content deletions since the snapshot using administrator actions before reopening the app. Use available operator records and confirmed deletion requests. The target recovery point is the latest snapshot, usually within about an hour. A missed backup widens that window. Changes after the snapshot can be lost, including deletion events that the operator can't reconstruct. Rotate the root verifier if it had changed since the snapshot.
6. Restore public access after verification and deletion replay. Confirm loopback and public HTTPS health, resume the timers, and run a fresh backup and restore check. Remove temporary copies of the backup once recovery is verified.

### Release recovery

If Actions reports `No space left on device` during SSH activation, check the release filesystem on the VM. Run `df -h /opt/virtue-crew/releases` for bytes, `df -i /opt/virtue-crew/releases` for inodes, and `sudo du -sh /opt/virtue-crew/releases` for the size of the release tree.

Before unpacking an archive, the activator removes older release directories while holding the deployment lock. It keeps the running release, the rollback target, and the requested release if already present. Allow room for an incoming release alongside the retained ones.

On an existing VM, install the reviewed activator from the `deploy/gce` directory in an operator session before retrying deployment. GitHub deployment updates the app release only.

```sh
sudo install -o root -g root -m 0644 activate-release.sh /usr/local/libexec/virtue-crew-activate
```

The next activation reclaims obsolete releases before extraction. If space is still exhausted, check the filesystem usage again before retrying.

After each restart, the activator allows up to 120 seconds for both the loopback database health check and the release HTML comparison. This applies to deployments, manual rollbacks, and automatic recovery. A readiness timeout reports the release and the last failing check. The VM tries to restore the previous release when the new process fails readiness. A public HTTPS failure after loopback passes fails the Actions job. Check Caddy and DNS, then roll back if the release is responsible. To pause automatic deployments set `VIRTUE_CREW_DEPLOY_ENABLED=false` and let any active deployment finish. An operator can switch to the last healthy release with the following command.

```sh
cd /opt/virtue-crew
sudo -u virtue-crew-deploy /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin \
  /bin/bash /usr/local/libexec/virtue-crew-activate rollback
```

Rollback swaps release pointers and restarts against the same SQLite file. SQLite uses WAL. Take SQLite-consistent backups with the SQLite `.backup` command or online backup API, keep them outside the deploy user's writable tree, and verify restoration before releases that change the schema. An older release requires a compatible schema. Restore a backup only as an explicit operator recovery step with the service stopped. Preserve `current` and `previous` when removing older release directories, and do housekeeping while deployments are paused.

After an announcement has been created on schema migration `1760000000028`, binary-only rollback to a pre-Announcements release is unsupported. The older binary interprets announcement rows as Crew Chat. Stop the service and preserve a SQLite-consistent backup of the current database before starting an older binary. Use an explicitly approved schema downgrade that reverts `1760000000028` and deletes announcements, their photos and reactions, reports, queued notifications, and per-member read and mute state. Alternatively, restore a pre-Announcements backup, which loses all database changes made since that backup. Both paths require an operator decision. Keep destructive recovery manual.

After a sobriety celebration has been created on migration `1760000000030`, binary-only rollback to a pre-Sobriety release is unsupported: the older UI presents automated celebrations as member-authored messages. A database trigger prevents editing their generated text, but does not correct that presentation. Stop the service and preserve a SQLite-consistent backup before an explicitly approved downgrade. Reverting `1760000000030` deletes celebrations and their reactions and reports, and removes sobriety dates and preferences. Restoring a pre-migration backup instead loses subsequent database changes. Keep either destructive recovery manual.

Migration `1760000000033` stores attendance notices separately from chat messages. During a binary rollback, the previous server reads only ordinary chat history and allocates new message IDs above the reserved notice IDs. Older clients also receive ordinary history from the new server. An explicitly approved schema downgrade removes published notices and pending publications while preserving RSVPs and chat messages.

Migration `1760000000047` allows a morning and an afternoon roundup on the same Pacific date. Binary-only rollback to a server that already supported morning roundups breaks its scheduled writes because its conflict target requires a unique date. Its history endpoint also returns afternoon roundups to older clients with a morning label. To restore morning roundup behavior, stop the service, preserve a SQLite-consistent backup, and perform an explicitly approved schema downgrade before restarting the older release. The downgrade removes afternoon roundup rows and preserves morning rows and chat message IDs.

Update the installed activator and host config through the operator when their files change. To rotate the deploy key, add the new public key with the same IAP source and `restrict` options, update the GitHub environment secret, verify a deploy, then remove the old key.
