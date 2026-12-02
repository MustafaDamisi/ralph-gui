# Proposal: improve-parallel-scheduling

## Why
The first real parallel run (`C:\Users\Mustafa\Desktop\test`, run `20261202T160544Z-dqnc61`: 13 tasks, 4 agents, loop mode, Haiku) finished correctly in 7m45s for $1.01, but it showed four problems with how `add-parallel-agents` schedules and lands work:

1. **Conflicts count as failed attempts.** Tasks 1.1 and 3.2 each used 5 of 5 attempts, mostly on landing conflicts, and would have become `blocked`, stopping the whole run, after one more. A task was being punished for contention, not for its own work.
2. **Conflicts throw work away.** A conflicting task was deleted and redone from scratch: 28 Claude calls for 13 tasks, and about 15 of them were redone work, mostly because of 13 landing conflicts.
3. **Scheduling is blind.** Tasks start in file order, regardless of which files they touch. 11 of the 13 tasks edited the same two files (`site/styles.css`, `tests/design.test.mjs`), so four agents mostly raced each other.
4. **Dependencies are ignored.** Task 1.1, "Write the design test suite", ran at the same time as the features it tests, so its tests failed (14 failures), and it landed last after 3 conflicts.

The UI made it worse: every conflict restart logged a new "Agent for X works in…", which looked like more than 4 agents spawning and failing.

## What
1. **Conflicts get their own retry counter.** A landing conflict never increments `attempts`. Instead it counts toward `maxConflictRetries` (new config key, default 3), in single-pass and loop mode alike, since the conflict isn't the task's fault. When the limit runs out, the task ends `conflict`. A `conflict` task never stops the run (unlike `blocked`) and doesn't block other tasks, except the ones that depend on it.
2. **Resolve instead of redo.** On a conflict, Ralph creates a fresh worktree at the newer HEAD and cherry-picks the task's previous commit there without committing, leaving the conflict markers. Claude then gets a short **conflict-resolution prompt**: the task, the list of conflicted files, and "keep both sides' intent; remove every conflict marker". The validators (and reviewer, if enabled) then run as usual before landing again. If markers remain, or the validators fail, the normal loop continues in that worktree.
3. **File-aware scheduling.** Tasks can declare `- **Files:** a, b/` in `tasks.md` (paths, or folders ending in `/`). The scheduler never runs two tasks whose file sets overlap, and it starts the first *eligible* task in file order, so independent tasks can move ahead of waiting ones. Tasks without `Files:` keep today's behavior.
4. **Dependencies.** Tasks can declare `- **After:** 1.1, 2.3`. A task starts only after its selected dependencies are `done`. If a dependency ends unsuccessfully, the dependent task ends `skipped` (new status) without running.
5. **The planner writes the hints.** The bundled plan procedure asks for `Files:` and `After:` lines on every task.
6. **Clearer progress in the UI.** A "Running: n of N agents" counter, a `waiting` pill (with the reason, files or dependency) for eligible-but-held tasks, conflict retries shown as "resolving conflict 1/3" instead of new agents, and pills for `skipped` and `conflict`.

## Scope
- `src/core/tasks-file.ts`: parse `files` and `after` from task bodies.
- `src/core/scheduler.ts`: a pure eligibility function (overlap and dependencies).
- `src/core/runner.ts`: separate conflict counter, resolve-on-conflict flow, scheduler integration, and new `task_waiting`/`conflict_retry` events.
- `src/core/prompts.ts`: conflict-resolution prompt. `src/core/templates/plan.ts`: hint format.
- Config `maxConflictRetries`, UI progress display, README.

## Non-goals
- Inferring files or dependencies automatically (by static analysis or by asking Claude before running). Hints come from the plan, or the user edits `tasks.md`.
- Glob patterns in `Files:` (only exact paths and folder prefixes).
- Changing sequential (`agents: 1`) behavior, beyond honoring `After:` order. Sequential runs already go in file order, so `After:` only causes `skipped` when a dependency failed.
- Re-planning or reordering tasks in `tasks.md`.

## Risks
- **Wrong or missing hints.** Missing `Files:` falls back to today's behavior, and wrong hints only cost parallelism or produce conflicts, which are now handled cheaply. Correctness is still guarded by the validators and landing.
- **Dependency cycles or unknown ids in `After:`.** Unknown ids (not in the change) are ignored with a warning. Ids that are not selected and not done are treated as satisfied (the user chose not to run them), with a warning. Cycles among selected tasks make those tasks `skipped`, with an error log naming the cycle; they never deadlock.
- **A half-resolved conflict gets committed.** Mitigation: before landing, the runner checks the worktree for leftover conflict markers (`<<<<<<<`, `=======`, `>>>>>>>` at line starts) in the previously conflicted files and treats any as a failed attempt.
- **Starvation.** A task whose files are always busy waits; since running tasks always finish (attempt and conflict limits), it eventually runs. The scheduler is re-evaluated after every task ends.
