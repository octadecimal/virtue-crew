---
name: virtue-new-feature
description: Use when drafting a member-facing new feature or improvement announcement for the current branch's Virtue Crew pull request or a specified PR, including previously merged PRs.
---

Draft an announcement for Virtue Crew members using the changes in one pull request.

`/virtue-new-feature` uses the current branch's PR. `/virtue-new-feature 123` uses PR #123 in the current Virtue Crew repository, whether open, merged, or closed. An explicit PR URL also works.

Include `improvement` to draft an improvement announcement: `/virtue-new-feature improvement` uses the current branch's PR, and `/virtue-new-feature improvement 123` uses PR #123. A PR URL can replace the number. Without `improvement`, treat the announcement as a new feature.

1. Resolve the specified PR or the current branch's PR. When available, use read-only `gh pr view` and `gh pr diff`, passing the supplied number or URL to both commands. If there is no matching PR or the match is ambiguous, ask for the PR link.
2. Read the PR description and diff, and use code at the PR head when needed to verify member-facing behavior and exact UI labels. For historical PRs, use evidence from that PR's revision. Keep the announcement within the PR's scope and exclude uncommitted changes.
3. If the PR has no member-facing feature or improvement to announce, explain that briefly. Otherwise, use the template below.

Aim for 80–150 words of plain language. Use exact UI labels and mention technical details only when members need them to use the feature. Describe verified behavior. Claims about availability or rollout require evidence beyond merge status. Omit any section that would be empty or irrelevant.

Never use em dashes in announcements. Use commas, periods, or parentheses instead. Check the final draft for em dashes before returning it.

Turn navigation paths into inline Markdown links when the destination can be verified from the app's routes and public site URL, using the navigation labels as the link text (for example, `Profile → Privacy`). Use a verified absolute URL that opens the intended screen. Do not guess URLs or link a parent screen as though it opens a nested tab or dialog; keep plain navigation steps when no direct link is supported or verified.

```markdown
## 🎉 New Feature: **[Short feature name]**

[In one or two sentences, explain what members can do and why it helps.]

### What’s new

- [One meaningful member-facing change. Add a second bullet if useful.]

### Try it

[In one or two sentences, say where to find the feature and how to get started.]
```

For improvements, replace the first heading with `## 🔧 Improvement: **[Short improvement name]**`. Always bold the feature or improvement name with Markdown.

Return the announcement in a single fenced Markdown block for copying. This skill only drafts text. Do not post, publish, or edit the PR.
