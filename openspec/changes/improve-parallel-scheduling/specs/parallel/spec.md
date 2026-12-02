# parallel (delta for improve-parallel-scheduling)

## MODIFIED Requirements

### Requirement: Landing a task
When a parallel task passes (validators, and the reviewer gate if enabled), the runner MUST, holding a lock so only one task lands at a time:
1. In the worktree, restore the change's `tasks.md` to HEAD, then commit with `commitTask`.
2. In the main working tree (on the run branch), `git cherry-pick` that commit.
3. Tick the task in `tasks.md` and amend the commit (`--no-verify`, same message), record it in the review session, and make it the new last good commit.

If the cherry-pick conflicts, it SHALL run `cherry-pick --abort` and leave the main tree clean. **The conflict SHALL NOT count as an attempt: it counts toward `maxConflictRetries` and starts conflict resolution (see Conflict resolution), in single-pass and loop mode alike. When `maxConflictRetries` is exhausted, the task ends with status `conflict`. A `conflict` task SHALL NOT stop the run.**

#### Scenario: One commit per task, in landing order
- **GIVEN** `agents: 2`, tasks 1.1 and 1.2 editing different files, and passing validators
- **WHEN** the run finishes
- **THEN** the run branch gained exactly 2 commits `ralph: 1.1 …` and `ralph: 1.2 …`, each containing its file and its own `tasks.md` tick, `tasks.md` shows both ticked, and `git status` is clean

#### Scenario: Conflicts do not use attempts
- **GIVEN** `agents: 2`, loop mode, `maxAttemptsPerTask` 1, and tasks 1.1 and 1.2 that both rewrite line 1 of `a.txt`, with 1.1 landing first and 1.2's resolution landing cleanly
- **WHEN** the run finishes
- **THEN** both tasks are `done`, and 1.2's `task_finished` has `attempts: 1` and `conflicts: 1`

#### Scenario: Conflict retries exhausted
- **GIVEN** `maxConflictRetries` 0, `agents: 2`, single-pass, and the same conflicting tasks
- **WHEN** the run finishes
- **THEN** 1.1 is `done`, 1.2 is `conflict`, the run status is `failed` (not `blocked`), and `git status` is clean

## ADDED Requirements

### Requirement: Conflict resolution
On a landing conflict with retries left, the runner MUST:
1. Dispose the task's worktree and create a fresh one at the run branch's current HEAD.
2. Run `git cherry-pick --no-commit <previous task commit>` there, then `git cherry-pick --quit`, keeping the conflicted files with their markers.
3. Emit `conflict_retry { taskId, retry, max, files }`.
4. Run Claude in that worktree with the conflict-resolution prompt.

The prompt SHALL contain the task id, title and body, the conflicted file paths, and the instructions "keep the intent of both sides" and "remove every conflict marker". After Claude, if any of those files still has a line starting with `<<<<<<<`, `=======` or `>>>>>>>`, the attempt SHALL be treated as failed with that list as its failure output (continuing the normal attempt loop in the same worktree). Otherwise validators, the reviewer gate and landing proceed as usual.

#### Scenario: Resolution reuses the previous work
- **GIVEN** a conflicting task 1.2 whose previous commit added `b.txt` and changed `a.txt`
- **WHEN** conflict resolution starts
- **THEN** the new worktree is at the newer HEAD, contains 1.2's `b.txt`, `a.txt` contains conflict markers, a `conflict_retry` event lists `a.txt`, and the next Claude prompt contains "remove every conflict marker" and "a.txt"

#### Scenario: Leftover markers fail the attempt
- **GIVEN** a fake Claude that leaves the markers in `a.txt` during resolution, then removes them on the next attempt
- **WHEN** the task continues
- **THEN** the first resolution attempt counts as a failed attempt whose failure output mentions `a.txt`, and the task is `done` after the next attempt

### Requirement: File-aware scheduling
`nextEligible(queue, running, finished)` MUST return the first task in file order that:
- is not finished or running;
- has no `files` entry overlapping any running task's `files` (equal paths, or one is a folder prefix ending in `/` of the other, compared case-insensitively with `/` separators);
- has all its selected `after` dependencies `done`.

Tasks without `files` SHALL NOT be held back for file reasons. With `agents > 1`, the runner SHALL start eligible tasks whenever an agent is free and re-evaluate after every task ends, emitting `task_waiting { taskId, reason }` once per task when it is held (reason `files: <path>` or `after: <id>`).

#### Scenario: Overlapping files never run together
- **GIVEN** `agents: 3` and tasks 1.1 (`site/styles.css`), 1.2 (`site/`), 1.3 (`docs/a.md`), with a fake Claude that waits until released
- **WHEN** the run starts
- **THEN** 1.1 and 1.3 run, 1.2 does not run until 1.1 finishes, and a `task_waiting` event for 1.2 mentions `site/styles.css`

#### Scenario: Later independent task moves ahead
- **GIVEN** `agents: 2` and tasks 1.1 (`a.css`), 1.2 (`a.css`), 1.3 (`b.css`)
- **WHEN** the run starts
- **THEN** the first two Claude processes are for 1.1 and 1.3

#### Scenario: Pure eligibility function
- **WHEN** `nextEligible` is given a queue of 1.1 (`files: ["x/"]`), 1.2 (`files: ["X/y.ts"]`) and 1.3 (no files), with 1.1 running
- **THEN** it returns 1.3

### Requirement: Task dependencies
A task MUST NOT start until every dependency in its `after` list that is selected in this run is `done`. When such a dependency ends with any other status, the dependent task SHALL end `skipped` with `attempts: 0` and a log naming the dependency, and SHALL NOT start Claude. Dependencies that are not selected and not ticked in `tasks.md` SHALL be treated as satisfied with one warning log, and unknown ids SHALL be ignored with one warning. Selected tasks in a dependency cycle SHALL end `skipped` with an error log naming the cycle. This applies with any number of agents.

#### Scenario: Test suite first
- **GIVEN** `agents: 4`, task 1.1 (no after) and tasks 2.1 and 2.2 with `after: ["1.1"]`
- **WHEN** the run starts
- **THEN** only 1.1 runs at first, and 2.1 and 2.2 start after 1.1 is `done`

#### Scenario: Failed dependency skips dependents
- **GIVEN** single-pass, task 1.1 failing its validators, and 2.1 with `after: ["1.1"]`
- **WHEN** the run finishes
- **THEN** 1.1 is `failed`, 2.1 is `skipped`, Claude ran only for 1.1, and the run status is `failed`

#### Scenario: Cycle
- **GIVEN** tasks 1.1 `after: ["1.2"]` and 1.2 `after: ["1.1"]`, both selected
- **WHEN** the run finishes
- **THEN** both are `skipped`, no Claude process ran, and an error log names "1.1" and "1.2"
