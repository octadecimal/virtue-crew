# Virtue Crew

Virtue Crew is an invite-only app for planning meetups and staying in touch. Weekly availability follows each member’s saved home time zone. One-time windows and meetup times display in the viewer’s device time zone, while meetup date ranges use the planning zone saved at creation. Organizers use overlapping free time to suggest meetup times, collect RSVPs, and confirm plans. Members can talk in Crew Chat or send direct messages.

## Run locally

Install Node.js 24 and Git. From the root of a full Git checkout, run the following in PowerShell. The build uses Git history to generate the changelog. The admin command prompts for a password of at least eight characters and creates the first admin in the local SQLite database.

```powershell
npm ci
npm run build
$env:HOST = '127.0.0.1'
$env:PORT = '8080'
$env:DB_PATH = Join-Path (Get-Location) 'data/virtue-crew.sqlite'
node server/dist/admin.js crew-admin
npm start
```

Open [Virtue Crew](http://127.0.0.1:8080) and sign in as `crew-admin` with the password you entered. Open **Invites** to create links for new members. Each link can be used once and expires after seven days.

The [developer and operator guide](docs/operations.md) covers Docker, tests, demo data, and deployment. The [GCE deployment runbook](deploy/gce/README.md) covers the existing production setup.

## Contributing

Bug reports, feature ideas, documentation improvements, and pull requests are welcome. See the [verification instructions](docs/operations.md#verify) for running tests locally.

## License

Virtue Crew is free and open source under the [MIT License](LICENSE).
