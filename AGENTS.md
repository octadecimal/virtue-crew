# Language

Always use TypeScript for client and server application code. JavaScript is
allowed for scripts, but prefer TypeScript where appropriate.

# Remote CI approval

Implementation requests authorize local verification and commits. Wait for the
user's explicit approval of the current thread before triggering remote CI.
This includes manual runs, reruns, pushes, and pull request actions that start
checks. An implementation request or design sign-off alone does not approve CI.

When local work is ready, ask for thread approval if it is still pending. Once
approved, push the branch, open or update the pull request, and get the current
head green. Ordinary CI repairs and reruns are covered by that approval. Honor
any explicit plan-only, local-only, no-push, or no-PR instructions.
