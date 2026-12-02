# Tasks: add-review-and-undo

Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Tests never spawn the real `claude` and never use the network. Git tests use the real `git` binary in `fs.mkdtemp` repos with an isolated config (`GIT_CONFIG_GLOBAL` pointing to a temp file, `GIT_CONFIG_NOSYSTEM=1`) and are skipped with `describe.skipIf` when `git --version` fails.

## 1. Config
- [x] 1.1 Add `isolation` to the config
  - **Implementation:** in `src/core/config.ts` add `isolation: 'branch' | 'none'` to `RalphConfig` and `DEFAULT_CONFIG` (default `'branch'`); `mergeConfig` throws a `ConfigError` mentioning "isolation" for any other value. Mirror the type in `web/src/api.ts`.
  - **Test plan:** extend `tests/core/config.test.ts`: *Defaults without config* asserts `isolation === 'branch'`; new *Bad isolation refused* (`{"isolation":"worktree"}`).

## 2. Git layer
- [x] 2.1 `src/core/git.ts` wrapper
  - **Implementation:** `type GitRunner = (args: string[], opts: { cwd: string }) => Promise<{ exitCode: number | null; stdout: string; stderr: string }>`; the default uses `child_process.execFile('git', args, { cwd, maxBuffer: 32 MB, windowsHide: true })`. A `createGit(cwd, run = defaultGitRunner)` returns: `isRepo`, `hasCommits`, `currentBranch` (undefined when detached), `headCommit`, `dirtyPaths` (`status --porcelain -z`, dropping paths under `.ralph/`), `createBranch(name)` (`checkout -b`), `checkout(name)`, `commitTask(id, title, sessionId)` (`add -A -- . ":(exclude).ralph"` then `commit --no-verify -m <msg> -m "Ralph-Session: …\nRalph-Task: …"`, with the identity fallback from the spec), `resetHard(commit)` plus `clean(-fd -e .ralph)`, `numstat(commit)`, `diff(commit)` (both with `-- . ":(exclude).ralph"`), `revert(commit)` (on conflict: `revert --abort`, then throw `GitConflictError`), `merge(branch, message)` (`merge --no-ff -m`; on conflict: `merge --abort`, throw `GitConflictError`), `deleteBranch(name)` (`branch -D`). Non-zero exits throw `GitError` with stderr.
  - **Test plan:** `tests/core/git.test.ts` covers *No shell* (spy runner), *Fallback identity*, *Diff of one task* (numstat and text) and the conflict paths of `revert` and `merge`, using real temp repos.

## 3. Review session store
- [x] 3.1 `src/core/review.ts` store
  - **Implementation:** a `ReviewSession` type as in the review spec. `loadSessions(root)`, `saveSession(root, s)` (write a temp file then rename, under `.ralph/reviews/`), `pendingSessionForBranch(root, branch)`, `upsertTask(session, { taskId, title, commit })` (a retried task replaces its entry and resets the decision to `pending`).
  - **Test plan:** `tests/core/review.test.ts`: save/load round trip, `upsertTask` replace semantics, and *Persisted across restart* (a new load sees the same data).

## 4. Runner isolation
- [x] 4.1 Preconditions and the run branch
  - **Implementation:** in `src/core/runner.ts`, before `run_started`, resolve the effective isolation (`'none'` if `config.isolation === 'none'` or not a git repo). In branch mode, check *Branch isolation preconditions* (throw a `PreconditionError` whose message contains "commit or stash" when the tree is dirty), then either continue the pending session for the current `ralph/*` branch or create `ralph/<sessionId>` (sessionId = runId) and a new session. Add `isolation`, `sessionId`, `branch` and `warning?` to `run_started`. Inject the git runner via `RunnerDeps.git` (default `defaultGitRunner`). Export a `checkPreconditions(root, config, git)` that the server reuses.
  - **Test plan:** `tests/core/runner-isolation.test.ts` covers *Dirty tree refused*, *Run logs don't count as dirty*, *Branch created*, *Continue a pending session* and *Not a git repo* (real git, fake Claude).
- [x] 4.2 Per-task commits and rollback
  - **Implementation:** after a pass and the `tasks.md` tick, branch mode calls `commitTask`, records it with `upsertTask`, and adds `commit` to `task_finished`. On `failed`/`blocked`/`stopped`, roll back with `resetHard(lastGood)` and `clean()`, where `lastGood` is the most recent task commit of this run, else the session's latest commit, else `baseCommit`. Keep the `checkpointCommits` path only for `'none'`.
  - **Test plan:** the same file covers *Task commit*, *Blocked task leaves no trace*, *Ignored files survive* and *Ignored in branch mode*. Existing `tests/core/runner.test.ts` tests stay green; their temp dirs aren't git repos, so they exercise the `'none'` path (update *Off by default* to state `isolation: 'none'` explicitly).
- [x] 4.3 Reviewer note in the prompt
  - **Implementation:** add `reviewerNote?: string` to `ImplementPromptInput` and `RunnerOptions`; when set, append `## Reviewer note` plus the verbatim note on every attempt.
  - **Test plan:** `tests/core/prompts.test.ts` adds *Reviewer note* and asserts *First attempt* has no "Reviewer note".

## 5. Review actions
- [x] 5.1 Accept, reject, merge and discard in `src/core/review.ts`
  - **Implementation:** `acceptTask`, `rejectTask` (requires the current branch to be the session branch and a clean tree, then `revert` and record `revertCommit`), `mergeSession` (refuse while any task is `pending`, naming the tasks; checkout base, `merge`; on conflict check the run branch out again and rethrow; on success `deleteBranch` and mark `merged`), `discardSession` (checkout base, `deleteBranch`, mark `discarded`). Refuse actions on non-`pending` sessions.
  - **Test plan:** `tests/core/review-actions.test.ts` covers *Reject reverts*, *Reject conflict*, *Merge blocked by pending tasks*, *Merge* and *Discard* on real temp repos built by the runner with a fake Claude.
- [x] 5.2 Retry with note
  - **Implementation:** `retryTask(session, taskId, note, mode)` rejects the task if not already rejected, then returns runner options for `{ change, taskIds: [taskId], mode, reviewerNote: note }` on the same branch. The change name is stored per task in the session (add `change` to the task entry in 3.1).
  - **Test plan:** *Note reaches Claude*: the fake Claude's recorded args contain the note; afterwards the session task has a new commit and `decision: 'pending'`.

## 6. Server
- [x] 6.1 Review endpoints and workspace fields
  - **Implementation:** in `src/server/app.ts` add the endpoints from the api spec. A `ReviewError` maps to 400, `GitConflictError` to 409 `{ error, conflict: true }`, an unknown session/task to 404, and an active run to 409. `POST /api/runs` calls `checkPreconditions` first and returns 400 with the message. `GET /api/workspace` adds `isolation` and `pendingReview`.
  - **Test plan:** extend `tests/server/app.test.ts`: *Busy while running*, *Unknown task*, *Conflict reported*, *Dirty tree rejected*, plus one happy path (run, accept both, merge → 200 and the session is `merged`).

## 7. UI
- [x] 7.1 API client and header status
  - **Implementation:** add the review methods to `web/src/api.ts`. Show the isolation status and the "No undo" warning in the `App.tsx` header; show the precondition error on the Implement tab (it already shows `run.error`).
  - **Test plan:** `tests/ui/app.test.tsx` adds *No-undo warning* and asserts a fourth tab "Review".
- [x] 7.2 Review screen
  - **Implementation:** `web/src/screens/ReviewScreen.tsx`: a task list (decision pill, files with `+N −M`, Accept / Reject / Retry with note), a diff panel (one line per element, class `add` for `+`, `del` for `-`, `hunk` for `@@`, never for `+++`/`---` headers), a retry form (textarea + mode radio + Confirm), and Merge / Discard with an inline confirmation step. Refresh the session after each action; show 409 conflict messages. When a retry starts, hand its `runId` to the Implement tab (switch tab and attach). Add CSS for `.diff .add/.del/.hunk` using the existing tokens.
  - **Test plan:** `tests/ui/review.test.tsx` covers *Merge enabled only when all decided*, *Diff rendered*, *Retry with note* and *Empty state*.

## 8. Docs and final check
- [x] 8.1 README and full gate
  - **Implementation:** a README section "Review and undo" covering the clean-tree requirement, the run branch, Accept/Reject/Retry, Merge/Discard, `isolation: "none"`, and why run-branch commits use `--no-verify`.
  - **Test plan:** `npm run typecheck && npm test && npm run lint && npm run build` all exit 0, and every scenario in this change's specs maps to a passing test.

## 9. Manual end-to-end (non-gating)
- [ ] 9.1 Dogfood on a scratch repo
  - **Implementation:** `git clone ../Ralphy %TEMP%\ralphy-review`, run 2 tasks in Loop mode, then reject one, retry the other with a note, accept and merge.
  - **Test plan:** checklist: the main branch is untouched until Merge; a blocked task leaves `git status` clean; the diff panel matches `git show`; Discard restores `baseCommit`. Also covers the checks carried over from `build-ralph-gui` 10.1: live output appears; checkboxes tick only after validators pass; Stop kills Claude (no `claude` left in Task Manager); `.ralph/runs/*.jsonl` is written. Record findings here.
  - **Status at archive (2026-12-02):** not run yet (non-gating). Still owed, together with `build-ralph-gui` 10.1: run it on a scratch clone before relying on Review/Undo for real work.
