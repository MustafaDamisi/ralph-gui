# Tasks: pause-resume

Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Tests never spawn the real `claude` and never use the network. Git tests use real git in temp repos with `RALPH_GUI_HOME` set to a temp folder.

## 1. State file
- [x] 1.1 `src/core/run-state.ts`
  - **Implementation:** the `RunState` type (fields from the proposal), `writeRunState` (temp file + rename), `readRunState` (not-found / corrupt errors, safe id check), `listRunStates(root)`, and `tasksHash(md)` (SHA-256 of `tasks.md` with every checkbox normalized to `[ ]`).
  - **Files:** src/core/run-state.ts, tests/core/run-state.test.ts
  - **Test plan:** `tests/core/run-state.test.ts`: round trip, atomic write (no `.tmp` left behind), *Corrupt state rejected*, unsafe id, `tasksHash` ignores checkbox changes but not title changes.
- [x] 1.2 Runner writes state
  - **Implementation:**
    - `ImplementRun` writes the state on `run_started`, `attempt_finished`, `task_finished` and at the end (`finished`).
    - Track `attempts`, `conflicts` and `lastFailure` per task, and `lastGoodCommit`.
    - Add `paused`/`interrupted` to `RunStatus` and the `run_paused`/`run_resumed`/`run_interrupted` events in `events.ts`.
  - **Files:** src/core/runner.ts, src/core/events.ts, tests/core/run-state.test.ts
  - **After:** 1.1
  - **Test plan:** *Round trip* via a real sequential loop run with a fake Claude; all existing runner tests stay green.

## 2. Pause and resume in the runner
- [x] 2.1 Graceful and immediate pause
  - **Implementation:**
    - `pause(now)` sets a `pausing` flag checked at the attempt and task boundaries (sequential loop and parallel `fill()`).
    - `now` kills live handles like `stop()` but marks the outcome `paused`; the killed attempt is not counted.
    - Roll back unfinished tasks: reset to `lastGood` (sequential) or dispose the worktree (parallel).
    - Write the state with `status: "paused"` and emit `run_paused`.
  - **Files:** src/core/runner.ts, tests/core/runner-pause.test.ts
  - **After:** 1.2
  - **Test plan:** `tests/core/runner-pause.test.ts`: *Graceful pause between tasks*, *Pause now does not use an attempt*, and pause during a parallel run (both agents stop, no worktrees remain).
- [x] 2.2 `resumeRunner(state, deps)` and preconditions
  - **Implementation:**
    - `checkResume(root, state, gitRunner)` returns the precondition message or nothing.
    - `resumeRunner` builds an `ImplementRun` from the state (a separate factory; restores the session via `loadSession`, plus `lastGood`, `totalCostUsd`, `attempts`, `conflicts` and `lastFailure`), queues the unfinished tasks through the scheduler, and emits `run_resumed`.
  - **Files:** src/core/runner.ts, src/core/run-state.ts, tests/core/runner-pause.test.ts
  - **After:** 2.1
  - **Test plan:** *Resume skips done tasks and keeps budget and attempts*, *Parallel resume recreates worktrees*, *tasks.md changed* and *Branch moved*, plus a refusal for a dirty working tree.

## 3. Server
- [x] 3.1 Endpoints and crash detection
  - **Implementation:**
    - Add `pause`, `resume`, `state`, `discard` and `resumable` to `app.ts`; the server checks for `run.pause` to answer 400.
    - `createApp` scans `listRunStates` at startup: `running` → `interrupted`, plus a `run_interrupted` log line.
    - A paused run is not `activeRun`.
  - **Files:** src/server/app.ts, tests/server/pause-resume-api.test.ts
  - **After:** 2.2
  - **Test plan:** `tests/server/pause-resume-api.test.ts`: *Pause, then resume through the API*, *Error cases*, *Paused run does not block others*, and *Running becomes interrupted* (a new app instance).

## 4. UI
- [x] 4.1 Pause / Resume / Discard controls and banner
  - **Implementation:**
    - `api.ts` gets `pauseRun(id, now?)`, `resumeRun(id)`, `getRunState(id)`, `discardRun(id)` and `listResumable()`.
    - `useRun` gets `pausing`/`paused` and keeps state on resume (no reset in `attach` when resuming the same id).
    - Implement gets the buttons and an inline Stop confirmation; Overview gets the banner.
  - **Files:** web/src/api.ts, web/src/runState.ts, web/src/screens/ImplementScreen.tsx, web/src/screens/OverviewScreen.tsx, tests/ui/pause-resume.test.tsx
  - **After:** 3.1
  - **Test plan:** `tests/ui/pause-resume.test.tsx`: *Pause then resume*, *Stop asks, Pause does not* and *Interrupted banner*; existing Implement/Overview tests stay green.

## 5. Docs and final check
- [x] 5.1 README and full gate
  - **Implementation:** README section "Pause and resume": graceful pause vs Pause now, what resume refuses and why, crash recovery (interrupted, never auto-resumed), Discard, and the new endpoints table.
  - **Files:** README.md
  - **Test plan:** the full gate exits 0, and every scenario in this change maps to a passing test.

## 6. Manual (non-gating)
- [x] 6.1 Pause a real run, restart the server, resume
  - **Status:** skipped at the owner's request (2026-12-03); not run by hand. Covered by automated tests only.
  - **Implementation:** on a scratch repo, start a 3-task loop run, pause after task 1, stop the server (Ctrl+C), start it again, and resume. Repeat, killing the server process mid-attempt (Task Manager), and check that the run shows as interrupted.
  - **Files:** openspec/changes/pause-resume/tasks.md
  - **Test plan:** checklist: resume continues at task 2 with the right remaining budget; the interrupted run shows a banner; Discard removes only the state file. Record findings here.
