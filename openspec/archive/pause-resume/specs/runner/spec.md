# runner (delta for pause-resume)

## ADDED Requirements

### Requirement: Pause
`ImplementRun.pause(now = false)` MUST:
- **Graceful (`now: false`):** let the Claude attempt in flight finish (including validators, reviewer gate and landing), start no new attempt or task, and end the run with status `paused`, emitting `run_paused { status: "paused", totalCostUsd }`.
- **Immediate (`now: true`):** kill every live Claude process tree. The killed attempt SHALL NOT count toward `attempts` unless its validators had already failed.

In both cases, a task that is not done SHALL be rolled back to the last good commit (sequential) or have its worktree removed (parallel), and its attempts and last failure output SHALL be saved in the state file. Plan, validate and archive runs SHALL NOT support pause.

#### Scenario: Graceful pause between tasks
- **GIVEN** a sequential loop run on tasks 1.1, 1.2 and 1.3 with a fake Claude that waits until released
- **WHEN** pause is requested while 1.1 runs, and then 1.1's Claude is released and passes
- **THEN** 1.1 is `done`, 1.2 never started, the run status is `paused`, and the state file has `taskStatus["1.1"] = "done"`

#### Scenario: Pause now does not use an attempt
- **GIVEN** a loop run whose Claude never exits, on attempt 2 of task 1.1
- **WHEN** `pause(true)` is called
- **THEN** the kill function was called, the run is `paused`, the state file has `attempts["1.1"] = 1`, and `git status` is clean

### Requirement: Resume
`resumeRunner(state, deps)` MUST build an implement run with the same run id that:
- appends to the same log and emits `run_resumed { status: "running" }`;
- continues from `totalCostUsd` (remaining budget = `configSnapshot.runBudgetUsd − totalCostUsd`), the saved `attempts`/`conflicts` and the last failure feedback;
- never re-runs `done` tasks, keeps dependents of failed tasks skipped, uses `configSnapshot` for limits and validators;
- re-attaches to the review session and branch, and in parallel runs recreates worktrees from the run branch HEAD.

#### Scenario: Resume skips done tasks and keeps budget and attempts
- **GIVEN** a paused run where 1.1 is `done`, 1.2 has used 2 of 3 attempts, `totalCostUsd` 1.2 and `runBudgetUsd` 5
- **WHEN** it is resumed
- **THEN** Claude is never started for 1.1, 1.2's next attempt is numbered 3 and its prompt contains the saved failure output, the first call's `--max-budget-usd` is 3.8, and the run ends `blocked` if attempt 3 fails

#### Scenario: Parallel resume recreates worktrees
- **GIVEN** a paused parallel run with 2 unfinished tasks
- **WHEN** it is resumed
- **THEN** each unfinished task runs in a fresh worktree at the run branch's current HEAD, and both land as one commit each

### Requirement: Resume preconditions
Resuming MUST be refused (no Claude started, nothing changed) with a message naming the reason when:
- the run branch is missing or its HEAD is not `lastGoodCommit`;
- `tasks.md`'s checkbox-normalized hash differs from `tasksHash`;
- the change folder is missing or `loadConfig` fails;
- the working tree has changes outside `.ralph/`;
- another run is active.

#### Scenario: tasks.md changed
- **GIVEN** a paused run, after which the user edits task 1.2's title in `tasks.md`
- **WHEN** resume is requested
- **THEN** it is refused with a message containing "tasks.md changed" and "start a new run"

#### Scenario: Branch moved
- **GIVEN** a paused run, after which the user commits to the run branch
- **WHEN** resume is requested
- **THEN** it is refused with a message containing "run branch moved"
