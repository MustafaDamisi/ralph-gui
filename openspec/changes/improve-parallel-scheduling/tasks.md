# Tasks: improve-parallel-scheduling

Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Tests never spawn the real `claude` and never use the network. Git tests use real git in temp repos (`tests/core/git-helpers.ts`) with `RALPH_GUI_HOME` set to a temp folder. Patch scripts with backslashes go through files, not shell heredocs (Git Bash collapses them).

## 1. Hints and config
- [x] 1.1 Parse `Files:` and `After:` hints
  - **Implementation:** in `src/core/tasks-file.ts`, add optional `files?: string[]` and `after?: string[]` to `Task`, read from body lines matching `/^\s*-\s*\*\*Files:\*\*\s*(.+)$/` and `/^\s*-\s*\*\*After:\*\*\s*(.+)$/`, normalized as the spec says. Mirror the fields in `web/src/api.ts` `TaskInfo`.
  - **Files:** src/core/tasks-file.ts, web/src/api.ts, tests/core/tasks-file.test.ts
  - **Test plan:** `tests/core/tasks-file.test.ts` covers *Hints parsed* and *No hints*; existing parser tests stay green.
- [x] 1.2 `maxConflictRetries` config key
  - **Implementation:** add to `RalphConfig`, `DEFAULT_CONFIG` (3), `mergeConfig` (integer 0–10) and `CONFIG_KEYS`; add a Settings field "Conflict retries".
  - **Files:** src/core/config.ts, web/src/screens/SettingsScreen.tsx, web/src/api.ts, tests/core/config.test.ts
  - **Test plan:** `tests/core/config.test.ts` covers *Default and bounds*.

## 2. Scheduler
- [x] 2.1 Pure eligibility and dependency checks in `src/core/scheduler.ts`
  - **Implementation:** `overlaps(a, b)` (case-insensitive, `/`-normalized, folder-prefix aware), `nextEligible(queue, running, finished, selectedIds)` returning `{ task } | { waiting: [{ taskId, reason }] }`, and `dependencyProblems(queue, allTasks)` returning unknown ids, unselected-open ids and cycles (DFS over selected tasks).
  - **Files:** src/core/scheduler.ts, tests/core/scheduler.test.ts
  - **After:** 1.1
  - **Test plan:** `tests/core/scheduler.test.ts` covers *Pure eligibility function*, plus overlap cases (equal paths, folder prefix both ways, case and backslash) and cycle detection of 2 and 3 tasks.

## 3. Runner
- [x] 3.1 Separate conflict counter and statuses
  - **Implementation:**
    - Add `skipped` to `TaskStatus`, and `conflicts?` to `task_finished`.
    - In `runTask`, conflicts increment a `conflicts` counter instead of `attempt` and are capped by `maxConflictRetries` in both modes. Exhausted → `conflict`.
    - The run status ignores `conflict`/`skipped` for "blocked" purposes (they count as failed).
    - History counts `skipped` and `conflict` as failed.
  - **Files:** src/core/runner.ts, src/core/events.ts, src/core/history.ts, tests/core/parallel.test.ts
  - **After:** 1.2
  - **Test plan:** `tests/core/parallel.test.ts` covers *Conflicts do not use attempts* and *Conflict retries exhausted*; update the old "Conflict in single-pass"/"Conflict retried in loop mode" tests to the new semantics.
- [x] 3.2 Resolve instead of redo
  - **Implementation:**
    - Git helpers `cherryPickNoCommit(commit)` (returns the conflicted paths from `diff --name-only --diff-filter=U`, then `cherry-pick --quit`) and `filesWithConflictMarkers(paths)`.
    - On a conflict: dispose the worktree, create a fresh one at HEAD, cherry-pick the previous worktree commit there without committing, emit `conflict_retry`, then run the resolution prompt (`buildConflictPrompt` in `prompts.ts`) as the next Claude call.
    - After any Claude call that follows a resolution, check for markers: any found → a failed attempt with the marker list as its output. Then continue the normal loop.
  - **Files:** src/core/git.ts, src/core/runner.ts, src/core/prompts.ts, src/core/events.ts, tests/core/conflict-resolution.test.ts
  - **After:** 3.1
  - **Test plan:** `tests/core/conflict-resolution.test.ts` (real git, fake Claude) covers *Resolution reuses the previous work* and *Leftover markers fail the attempt*.
- [x] 3.3 Scheduler integration and dependencies
  - **Implementation:**
    - The parallel `fill()` uses `nextEligible`, emits `task_waiting` once per task, ends dependents `skipped` when a dependency finished unsuccessfully, and logs the warnings and cycles from `dependencyProblems`.
    - The sequential loop also honors `after` (a dependency not `done` → `skipped`).
    - Add `agents` to `run_started` even when it is 1.
  - **Files:** src/core/runner.ts, src/core/events.ts, tests/core/scheduling.test.ts
  - **After:** 2.1, 3.1
  - **Test plan:** `tests/core/scheduling.test.ts` covers *Overlapping files never run together*, *Later independent task moves ahead*, *Test suite first*, *Failed dependency skips dependents* and *Cycle*.

## 4. Planner
- [x] 4.1 Hints in the plan procedure
  - **Implementation:** update the `tasks.md` format section of `src/core/templates/plan.ts` with the `Files:`/`After:` lines and an example (keeping the strict task-line rules).
  - **Files:** src/core/templates/plan.ts, tests/core/prompts.test.ts
  - **Test plan:** `tests/core/prompts.test.ts` covers *Plan prompt asks for hints*; the existing *Plan has no shell* test stays green.

## 5. UI
- [x] 5.1 Progress display
  - **Implementation:**
    - `reduceRunEvent` tracks `agents` (from `run_started`), `waiting` reasons (from `task_waiting`, cleared on `task_started`) and per-task `conflicts`; it renders `conflict_retry` lines.
    - The Implement screen shows the counter, the `waiting` pill with its title, and pills for `skipped`/`conflict`, plus "(n conflicts)" next to a finished task's status.
  - **Files:** web/src/runState.ts, web/src/screens/ImplementScreen.tsx, web/src/styles.css, tests/ui/parallel.test.tsx
  - **After:** 3.3
  - **Test plan:** `tests/ui/parallel.test.tsx` covers *Counter and waiting* and *Conflict retry line*.

## 6. Docs and final check
- [x] 6.1 README and full gate
  - **Implementation:** README "Parallel agents": `Files:`/`After:` hints (with an example), conflict retries vs attempts, `maxConflictRetries`, and the advice to keep Agents at 1 when every task touches the same file.
  - **Files:** README.md
  - **Test plan:** the full gate exits 0, and every scenario in this change maps to a passing test (check names against the test files, as in `/ralphy-validate`).

## 7. Manual (non-gating)
- [ ] 7.1 Re-run the landing-page scenario
  - **Implementation:** in a fresh copy of `C:\Users\Mustafa\Desktop\test` at commit `879a796`, plan the same change again (so the tasks get `Files:`/`After:` hints) and run it with 4 agents in loop mode, then compare with run `20261202T160544Z-dqnc61`.
  - **Test plan:** checklist: no task is blocked by conflicts; there are fewer Claude calls than 28; the test-suite task runs first; the UI never shows more than 4 running; conflict retries are labeled as such. Record the numbers here.
