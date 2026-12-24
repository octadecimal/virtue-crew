# Language

Always use TypeScript for client and server application code. JavaScript is
allowed for scripts, but prefer TypeScript where appropriate.

# Save confirmations

Use the shared `SaveToast` and `showSaveSuccess` pattern for transient
confirmations after a successful save or other user-initiated change. Keep
errors, retry controls, and persistent status or instructions inline.

Show pending work with a spinner inside the existing control or in a fixed
slot. Preserve labels, dimensions, and existing content while requests are
pending, and disable actions that depend on fresh data.

# CI and merge workflow

Implementation requests authorize local verification, commits, pushes, PR creation
and updates, and remote CI. Do not ask for a separate thread, publication, or CI
approval. Complete local checks and batch related fixes before pushing. Reuse valid
results for unchanged revisions; do not trigger redundant reruns.

For UI/runtime changes, prepare and check a local preview before PR/CI and keep it
running while CI runs. This does not require a separate approval pause unless the
user explicitly requested one. Get the current PR head green, then ask once for
hands-on testing and merge approval. Carry prior testing and explicit conditional
merge approval forward when the tested behavior is unchanged. Meaningful changes
after testing require renewed testing and approval. Ordinary CI repairs and
verification-only changes do not require renewed CI approval.

Merge still requires hands-on testing and explicit merge approval; implementation
approval alone does not authorize merge or deployment. Honor explicit plan-only,
local-only, no-push, and no-PR instructions.

# Commands

- Node.js 24 (npm 11). Install with `npm ci`.
- Fast checks before each push: `npm test` (tooling and e2e type checks, root
  script tests, server and client unit tests) and `npm run build`.
- Full local checks before a pull request is ready: the fast checks plus
  `npm run test:e2e` (Playwright; run `npx playwright install chromium` once).
  Run the browser journeys in `e2e/` that cover the changed feature; CI runs
  the full suite against the release archive.
- Preview: follow [Run locally](README.md#run-locally) with a disposable
  `DB_PATH`, and [Load the demo crew](docs/operations.md#load-the-demo-crew)
  when a slice needs seeded data.

# Branches and pull requests

- Read the default branch from the remote. Merge pull requests with
  `gh pr merge --merge`; never bypass branch protection.
- Branch protection requires `Semantic commits`. Treat the aggregate
  `Native build, tests, and restart` job as the overall result: it passes only
  when the plan check passes and the unit and release jobs pass, or are
  skipped for a docs-only pull request (`scripts/docs-only.mjs`).
- The slices of [the design refresh](docs/plans/design-refresh.md) branch from
  `release/2.0` and open their pull requests into it. Wherever a workflow says
  "default branch", they use `release/2.0`. Everything else uses `master`,
  which deploys to members on every merge. Never merge `release/2.0` into
  `master` without the user's explicit approval of that revision, and mark no
  other commit in that plan as breaking.
- Every commit subject uses Conventional Commits (`type(scope)!: description`).
- Files that often conflict between parallel slices: `server/src/migration.ts`
  and `server/src/database.ts` (migration registry and timestamps),
  `server/test/api.test.cts`, `client/src/styles.css`, and `e2e/crew.spec.ts`.
- Member-facing slices include tests at the right level and update
  `docs/operations.md` when user or operator behavior changes.

# Plans

Start with [the planning index](docs/plans.md), then read only the plans the
task needs. Plans live in `docs/plans/`, one file per plan, in Upshot's plan
format. Check and query them with `npm run upshot -- plans check`,
`npm run upshot -- plans status`, and `npm run upshot -- plans ready`. The
`upshot` script in `package.json` holds the one pinned Upshot commit.
