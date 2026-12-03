# Proposal: pause-resume

Source: `ralph-gui-improvement-notes.md` Section 1 (roadmap priority 2). See `openspec/roadmap.md`.

## Why
A long loop run can't be paused for lunch, a laptop sleep or a server restart. Stop is destructive (the current task rolls back and the user re-selects and re-runs from scratch), and after a crash there's no recovery at all. Run progress (task statuses, attempts per task, spent budget, last good commit, review session) exists only in memory in `ImplementRun` (verified in `runner.ts`).

## What
1. **Persistent run state:** `<repo>/.ralph/runs/<runId>.state.json`, written atomically (temp file + rename) on `run_started`, every `attempt_finished` and `task_finished`, and on pause/stop/finish. It holds only what resuming needs (fields below). Never prompts, secrets or Claude output; the `.jsonl` log remains the output record.
2. **Pause (implement runs only):**
   - **Pause** (graceful, the default button): the run stops at the next boundary. A Claude attempt in flight finishes, including its validators, reviewer and landing; no new attempt or task starts; then the state is saved and the run ends `paused`. The UI shows "Pausing after the current attempt…".
   - **Pause now** (offered while pausing): kills the in-flight Claude process tree like Stop does. That attempt is **not counted** (unless its validators already ran and failed), its uncommitted work is discarded (sequential: reset to the last good commit; parallel: worktree removed), and the task resumes later from its last good state.
   - A task whose last attempt failed and that is waiting for a retry is rolled back to the last good commit on pause (allowed by the notes: "unless it already failed validation"). Its attempts count and the last failure output (≤ 4,000 chars) are kept, so the retry after resume gets the same feedback.
   - **Parallel runs:** pause applies to all agents. In-progress worktrees are **recreated** on resume from the run branch's current HEAD, not re-attached. Re-attaching would keep half-written files from a killed or unfinished attempt, which the notes allow us to call unsafe.
   - **Plan, Validate and Archive runs:** `400 "pause is only supported for implement runs"`. A plan is a single Claude call; pausing it saves nothing.
3. **Resume:** same run id, same `.jsonl` log (appended), and the same review session and branch. The budget continues from the saved `totalCostUsd`, attempts per task are kept, done tasks never re-run, and dependents of failed tasks stay skipped (the scheduler's existing logic).
4. **Resume preconditions** (refuse with a clear 400, never silently redo or merge):
   - The run branch exists, and its HEAD is the saved last good commit.
   - `tasks.md` is unchanged apart from checkboxes (a hash of its content with all checkboxes normalized).
   - The change folder exists and the config is valid.
   - The working tree is clean (apart from `.ralph/`).
   - No other run is active.
5. **Crash recovery:** at startup, state files with `status: "running"` become `interrupted` (a `run_interrupted` event is appended to the log). `paused` stays as it is. Nothing ever auto-resumes. **Discard** deletes only the state file, and optionally the review branch through the existing Discard-run flow; logs and source code are never deleted.
6. **API:**
   - `POST /api/runs/:id/pause` (`{ now?: boolean }`), `POST /api/runs/:id/resume`, `GET /api/runs/:id/state`, `POST /api/runs/:id/discard`.
   - `GET /api/runs/resumable` is the single way to find paused/interrupted runs (the notes say "pick one"; this avoids changing `/api/workspace` and `/api/history` shapes).
   - New SSE events `run_paused`, `run_resumed`, `run_interrupted`.
7. **UI:**
   - Pause / Pause now / Resume / Discard on Implement.
   - An Overview banner for paused/interrupted runs, showing the remaining budget and the attempts left for each unfinished task.
   - Stop asks for confirmation; Pause doesn't.

## State file fields
`runId, kind, status (running|paused|interrupted|finished), change, taskIds, mode, model, agents, reviewerNote?, configSnapshot { runBudgetUsd, maxAttemptsPerTask, maxConflictRetries, failFastValidators, validators, reviewer, reviewerModel, allowedTools }, totalCostUsd, taskStatus, attempts, conflicts, lastFailure { taskId, validators: [{id, output≤4000}] }?, sessionId?, branch?, baseBranch?, lastGoodCommit?, tasksHash, createdAt, updatedAt`.

Resume uses `configSnapshot` (the settings the run started with), not today's config. Budget and attempts must not change under a paused run; `loadConfig` must still pass, so a now-invalid config blocks resume.

## Surface
`pause(now)` lives on `ImplementRun` only, and `resumeRunner(state, deps)` in `runner.ts` builds a resumed run (a separate factory, no half-filled constructor options). `Run` in `events.ts` gains an optional `pause?(now?: boolean): void`; the server checks for it to answer 400 for other kinds.

## Non-goals
No scheduled or automatic resume, no resume across repos, no pausing the Terminal, no changes to the budget model or to `maxAttemptsPerTask` semantics.

## Risks
- **Double-spending budget after a crash:** the cost of an attempt in flight at crash time is lost (it was never saved). Mitigation: the state is saved on every `attempt_finished`, so at most one attempt's cost goes uncounted. Documented in the UI ("cost of an interrupted attempt may be missing").
- **The user edits the repo while paused.** Mitigation: the preconditions refuse resume with a specific message ("the run branch moved", "tasks.md changed", "uncommitted changes").
- **State and log drift.** The state file is the source of truth for resume, and the log is append-only history; History keeps working from the log.

## Implementation notes
- `lastFailure` is stored per task (`{ "<taskId>": [{ id, command?, output }] }`) instead of a single `{ taskId, validators }` object, because parallel runs can have several tasks waiting for a retry.
- An attempt is counted when it starts (so the state saved at `attempt_finished` includes it) and uncounted again if "Pause now" kills it.
- A paused run emits `run_paused` instead of `run_finished`; the SSE stream and the web client close on either. History takes the last of `run_finished` / `run_paused` / `run_interrupted` and counts each task once (its last `task_finished`).
- Resume also requires the run branch to be checked out (otherwise it says which branch to check out), so it never switches branches by itself.
- Unrelated fix: the `add-review-and-undo` archive regression test now allows later MODIFIED deltas to append scenarios (token-quick-wins added one to "Repo config with safe defaults").
