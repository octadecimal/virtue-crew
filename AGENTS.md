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
