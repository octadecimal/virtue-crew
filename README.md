# Virtue Crew

Virtue Crew is an invite-only app for finding meetup times and staying in touch. In **My free time**, members save weekly hours and one-time windows. A weekly entry can cover several days, such as Monday through Friday from 5–9 pm. **Change one date** lets a member skip or replace a single occurrence. All meetups use these private schedules to suggest times that fit their dates and duration. Organizers see participation counts and can confirm a time for the crew. Dates and times use Las Vegas time.

## Run locally

Install Node.js 24 and run the following from the repository root in PowerShell. The admin command prompts for a password and creates the first administrator in the local SQLite database. Choose the username you want to use in place of `crew-admin`.

```powershell
npm ci
npm run build
$env:HOST = '127.0.0.1'
$env:PORT = '8080'
$env:DB_PATH = Join-Path (Get-Location) 'data/virtue-crew.sqlite'
node server/dist/admin.js crew-admin
npm start
```

Open [Virtue Crew](http://127.0.0.1:8080) and sign in with the account you created. Open **Invites** to generate links to share with crew members. Each invite can be used once and expires after 24 hours.

## Run with Docker

Build one image for the app and API. Use a named volume for the SQLite database so the data survives container replacement. These commands publish the app on the host’s loopback address.

```sh
docker build --tag virtue-crew .
docker volume create virtue-crew-data
docker run --detach --name virtue-crew --publish 127.0.0.1:8080:8080 --mount type=volume,source=virtue-crew-data,target=/data virtue-crew
docker exec --interactive --tty virtue-crew node server/dist/admin.js crew-admin
```

The container listens on `PORT` (default `8080`) and stores the database at `DB_PATH` (default `/data/virtue-crew.sqlite`). Mount a writable persistent volume at the database directory. Reuse that volume on replacement. The health endpoint is `GET /api/health`.

For remote access, place the container behind an HTTPS reverse proxy. With one trusted proxy directly in front of the app, set `TRUST_PROXY=1`, preserve the public `Host` header, and have the proxy set `X-Forwarded-Proto` and `X-Forwarded-For`. Restrict direct access to the container port to that proxy.

## Verify

```sh
npm ci
npm run build
npm test
npx playwright install chromium
npm run test:e2e
```

Playwright uses a temporary database and two isolated browser sessions. It exercises invite redemption, phone and area privacy, overlapping availability, and meetup confirmation. It restarts the production server and checks the saved session, profile, and confirmed meetup. CI runs the test against the extracted Node.js 24 release archive.

See the [GCE deployment runbook](deploy/gce/README.md) for production setup and operations.
