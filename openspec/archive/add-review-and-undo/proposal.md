# Proposal: add-review-and-undo

## Why
Today an implement run edits the user's working tree directly. A failed or blocked task leaves its half-done edits behind, the next task builds on top of them, and the only way to see what Claude changed is to leave the app and run `git diff`. People won't hand real work to an agent they can't review or undo, and that matters most for the unattended runs we want next (overnight mode).

Ralph GUI already decides "done" by the validators, not by Claude. This change adds the second half of trust: **every task becomes one reviewable, revertable commit on its own branch, and nothing reaches the user's branch until they approve it.**

## What
1. **Run branch (isolation mode `branch`, the new default for git repos).**
   - An implement run needs a clean working tree. It creates `ralph/<sessionId>` from the current branch and runs there.
   - Each task that passes its validators becomes exactly one commit, `ralph: <id> <title>`, which includes the `tasks.md` tick.
   - A task that fails, ends up blocked or is stopped is rolled back to the last good commit, so the next task always starts clean.
   - `.ralph/` (run logs, review state) is never committed and never cleaned.
   - The repo stays on the run branch after the run, so the user can also look at the changes in their own editor.
2. **Review session.** A run branch has one review session, stored in `.ralph/reviews/<sessionId>.json`. Further implement runs started while on that branch add their tasks to the same session.
3. **Review tab** with one row per committed task: its files, a colored unified diff, and three actions:
   - **Accept:** keep the commit.
   - **Reject:** `git revert` the commit on the run branch.
   - **Retry with note:** revert, then re-run that task with the user's note added to the prompt.
4. **Finish the session.**
   - **Merge into `<base>`** is enabled once every task is Accepted or Rejected. It checks out the base branch and merges with `--no-ff`; on a conflict it aborts the merge and reports it.
   - **Discard run** checks out the base branch and deletes the run branch.

Isolation is configurable in `.ralph/config.json`: `"isolation": "branch" | "none"`. With `none`, or in a folder that is not a git repo, the current behavior is kept (edits in place; `checkpointCommits` still applies), and the UI shows a warning that there is no undo.

## Scope
- `src/core/git.ts`: a small git wrapper using `execFile` (no shell) with an injectable runner.
- Runner changes for the run branch, per-task commits and rollback.
- `src/core/review.ts`: the review session store and the actions on it.
- New API endpoints and a fourth UI tab, **Review**.
- Config key `isolation`; the implement prompt gains an optional reviewer note.

## Non-goals
- Git worktrees (letting the user keep editing the main tree during a run). That needs per-worktree dependency installs (`node_modules`), so it gets its own change later.
- Line-level partial accept within a task, and editing diffs in the UI.
- Pushing branches or opening pull requests.
- Resolving merge or revert conflicts in the UI. The user resolves them with git; the app reports and aborts cleanly.
- An "Open in editor" integration.

## Dependencies
- Builds on `build-ralph-gui` (archived 2026-12-02 to `openspec/archive/build-ralph-gui/`). The MODIFIED requirements in this change refer to requirements now in `openspec/specs/api`, `runner` and `workspace`.

## Risks
- **Destroying user files during rollback.** Mitigation: a run refuses to start unless `git status --porcelain` (excluding `.ralph/`) is empty, so `git reset --hard` plus `git clean -fd` can only remove changes made during the run. Ignored files are never cleaned (no `-x`), and `.ralph/` is excluded.
- **Missing git identity.** Commits fail when `user.email` is unset. Mitigation: if `git config user.email` is empty, commit with `-c user.name="Ralph GUI" -c user.email=ralph-gui@localhost`.
- **Slow or failing pre-commit hooks** (lint-staged etc.) on every checkpoint. Mitigation: run-branch commits use `--no-verify`, because the configured validators are already the gate. The final merge into the base branch runs hooks normally.
- **Revert conflicts** when a later task builds on a rejected one. Mitigation: abort the revert, leave the branch unchanged, and tell the user to reject the later task first.
- **Detached HEAD or a repo with no commits.** Mitigation: refuse to start in branch mode, with a clear message.
- **The base branch moved during the run.** Mitigation: the merge uses `--no-ff`, which works when base has new commits; conflicts are aborted and reported (see above).
