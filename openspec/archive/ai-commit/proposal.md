# Proposal: ai-commit

Source: `ralph-gui-improvement-notes.md` Section 5 (roadmap priority 3), with Section 10.1 replacing 5.4's model rule. See `openspec/roadmap.md`.

## Why
Overview shows "{n} uncommitted" but offers no way to commit; the user leaves the app and writes the message by hand. The only user-facing commit flow is the first commit (`git-setup.ts`). Task commits use the fixed `ralph: <id> <title>` format.

## What
A two-step **Commit with AI** flow on Overview (shown when `uncommitted > 0`):
1. **Preview** (read-only): a dialog lists the dirty files (checkboxes, all checked except likely secrets), then one short Claude call writes a Conventional Commits message from the selected diff. The user can edit it, regenerate or cancel. The cost of the call is shown.
2. **Commit** (explicit click only): stages exactly the checked files and commits with the edited message, with **git hooks running** (`--verify`). If a hook fails, its output is shown and nothing is committed.

The rules from 5.3 apply:
- Never commit on Preview, never after a run, never `.ralph/` or ignored files.
- Refuse (400) when a run is active (409), HEAD is detached, the repo is on a `ralph/<id>` review branch ("finish or merge the review first"), the repo has no commits (use Initialize git), or nothing is dirty.
- Likely-secret files (the `git-setup.ts` patterns) are never sent to Claude. They're listed as "excluded from AI preview" and unchecked, and committing one requires ticking it explicitly.

## Decisions
- **Model (10.1 replaces 5.4's "Haiku by default"):** dialog picker → `config.commitModel` → Claude Code default. `commitModel` is added to config here; `model-preferences` later moves the resolution into its shared `resolveModel`. The dialog shows which model will be used and where that choice comes from.
- **Read-only Claude runs:** today every run uses `--permission-mode acceptEdits`, which auto-accepts file edits. For the commit-message run (no tools) and the reviewer (`Read`/`Glob`/`Grep`), `--permission-mode default` is the safer choice. In `-p` mode it can't prompt, so anything not explicitly allowed is denied. Both runs switch to it, and implement/plan/conflict runs keep `acceptEdits`. A manual task confirms with the real CLI that the reviewer still works.
- **Diff sent to Claude:**
  - `git diff HEAD --stat` plus `git diff HEAD` (staged and unstaged together) for the selected files.
  - New untracked text files are included as "new file" sections, read directly from disk.
  - Lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock*`) and binary files appear only in the stat.
  - The total is cut to 8,000 characters with "…(truncated)", reusing `tail()`'s pattern from the start of the text.
- **Budget:** `--max-budget-usd 0.10`. The call is a real run (`kind: "commit-message"`) with `run_started`/`run_finished`, so its cost appears in History. It obeys the one-active-run rule.
- **Identity:** the user's git identity. If none is set, the fallback `Ralph GUI <ralph-gui@localhost>` is used and the dialog says so before committing.

## Non-goals
No push, PR, amend, rebase or signing; no per-file messages; no automatic commits.

## Risks
- **Secrets leaking into the prompt.** Mitigation: the secret patterns are excluded from the diff and the untracked-file reads; a test asserts the fake Claude never receives them.
- **A stale selection** (a file changed or committed elsewhere after preview). Mitigation: Commit re-checks that every selected file is still dirty and refuses otherwise.
- **Hooks that modify files** (formatters). They run as in any normal `git commit`; the result is whatever git produces, and the dialog shows hook output on failure.

## Implementation notes
- `commitSelected` stages with `git add -A -- :(literal)<file>…` and commits with `git commit -- <files>`, so files the user had staged earlier but didn't tick stay out of the commit. Hook failures report git's stdout and stderr together (hooks usually print to stdout).
- `GET /api/git/status` also returns `fallbackIdentity`, which the dialog uses for its identity warning.
- Preview refuses (400) when only excluded files are selected: they are never sent to Claude, so there is nothing to describe. A Claude error or empty answer is 502; no answer within 60 s is 504 (the run is stopped).
- The Commit with AI button is shown only when the repo already has commits (a repo without commits gets the existing Initialize git card).
- `useModelChoice(root, scope)` gained an optional scope; the dialog uses `ralph.model.commit.<root>`.
