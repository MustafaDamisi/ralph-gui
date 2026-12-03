# parallel Specification

## Purpose
Running several tasks at once, each in its own git worktree, and landing each as one commit on the review branch.

_Introduced by change `add-parallel-agents` (archived 2026-12-02)._ _Updated by `multi-language` (2026-12-03)._

## Requirements

### Requirement: Agents option
Implement runs MUST accept `agents`, an integer from 1 to 4 (default 1). With `agents: 1`, behavior SHALL be exactly as before (no worktrees). With `agents > 1`, the run SHALL require branch isolation, failing with an error mentioning "branch isolation" otherwise, and SHALL run up to `agents` selected open tasks at once, starting them in file order.

#### Scenario: Two at a time
- **GIVEN** 3 selected tasks, `agents: 2`, and a fake Claude that waits until released
- **WHEN** the run starts
- **THEN** exactly 2 Claude processes run at first, and the third starts only after one of them finishes

#### Scenario: Requires branch isolation
- **GIVEN** a folder that is not a git repo
- **WHEN** a run with `agents: 2` starts
- **THEN** it ends with status `error` and a message mentioning "branch isolation"

### Requirement: Worktree per task
With `agents > 1`, each task MUST run in its own git worktree at `<ralphHome>/worktrees/<repoKey>/<runId>-<taskId>` (repoKey = the root folder's sanitized name plus the first 8 hex characters of the SHA-256 of the resolved root), detached at the run branch's HEAD when the task starts. Retries after failing validators SHALL reuse the same worktree, so Claude can fix its own previous attempt as in sequential runs; only a landing conflict SHALL replace it with a fresh worktree at the newer HEAD. Claude and the validators SHALL use the worktree as `cwd`. Then `worktreeSetup` applies:
- `"link"` (default): for Node repos, link `<root>/node_modules` into the worktree, with a `junction` on win32, when it exists. For other languages, nothing is linked and one log line explains why (Python's `.venv` holds absolute paths; Go, Rust, PHP and Java caches are global).
- `"none"`: nothing.
- Any other string: run it as a command in the worktree through the injected exec; a failing setup fails the attempt with its output.

A linked `node_modules` SHALL never be staged, committed or shown in a diff, and removing a worktree SHALL remove only the link, never the repo's own `node_modules`. Worktrees SHALL be removed when their task ends, and the run's worktree folder SHALL be removed and `git worktree prune` run at run end and at the start of every parallel run.

#### Scenario: Isolated edits
- **GIVEN** `agents: 2`, tasks 1.1 and 1.2, and a fake Claude that writes `out-<taskId>.txt` in its `cwd`
- **WHEN** both run
- **THEN** each `cwd` was a different folder outside the repo, neither file appeared in the main working tree before landing, and no worktree folders remain after the run

#### Scenario: Linked node_modules
- **GIVEN** `<root>/node_modules/pkg/index.js` exists and `worktreeSetup` is the default
- **WHEN** a parallel task runs and lands
- **THEN** inside its worktree `node_modules/pkg/index.js` is readable while the task runs, the landed commit contains no `node_modules` path, and after the run `<root>/node_modules/pkg/index.js` still exists

#### Scenario: Nothing linked for Python
- **GIVEN** a Python repo with a `.venv/` folder and the default `worktreeSetup`
- **WHEN** a parallel task's worktree is set up
- **THEN** no `.venv` or `node_modules` link exists in the worktree and a log line mentions ".venv"

### Requirement: Landing a task
When a parallel task passes (validators, and the reviewer gate if enabled), the runner MUST, holding a lock so only one task lands at a time:
1. In the worktree, restore the change's `tasks.md` to HEAD, then commit with `commitTask`.
2. In the main working tree (on the run branch), `git cherry-pick` that commit.
3. Tick the task in `tasks.md` and amend the commit (`--no-verify`, same message), record it in the review session, and make it the new last good commit.

If the cherry-pick conflicts, it SHALL run `cherry-pick --abort`, leave the main tree clean, and treat the attempt as failed: loop mode retries in a new worktree from the newer HEAD (counting as an attempt), and single-pass ends the task with status `conflict`.

#### Scenario: One commit per task, in landing order
- **GIVEN** `agents: 2`, tasks 1.1 and 1.2 editing different files, and passing validators
- **WHEN** the run finishes
- **THEN** the run branch gained exactly 2 commits `ralph: 1.1 …` and `ralph: 1.2 …`, each containing its file and its own `tasks.md` tick, `tasks.md` shows both ticked, and `git status` is clean

#### Scenario: Conflict in single-pass
- **GIVEN** `agents: 2`, single-pass, and tasks 1.1 and 1.2 that both rewrite line 1 of `a.txt` differently, with 1.1 landing first
- **WHEN** the run finishes
- **THEN** 1.1 is `done`, 1.2 is `conflict`, `a.txt` has 1.1's content, and `git status` is clean

#### Scenario: Conflict retried in loop mode
- **GIVEN** the same tasks in loop mode, where 1.2's second attempt (starting from the newer HEAD) applies cleanly
- **WHEN** the run finishes
- **THEN** both tasks are `done` and 1.2 took 2 attempts

### Requirement: Shared limits
With `agents > 1`:
- Each Claude call MUST get `--max-budget-usd` equal to the remaining run budget divided by `agents`, rounded down to cents (at least 0.01), and the run budget SHALL be checked before every attempt.
- A `blocked` task SHALL stop new tasks from starting while running tasks finish, and the run ends `blocked`.
- `stop()` SHALL kill every running Claude process, abort the validators, remove the worktrees, and end with `stopped`.

#### Scenario: Budget split
- **GIVEN** `runBudgetUsd` 4, `agents: 2` and no cost spent yet
- **WHEN** the first two calls start
- **THEN** each has `--max-budget-usd 2`

#### Scenario: Stop kills all agents
- **GIVEN** `agents: 3` and a fake Claude that never exits
- **WHEN** `stop()` is called while 3 tasks run
- **THEN** the kill function was called 3 times, the run is `stopped`, and no worktree folders remain
