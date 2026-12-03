# reliability Specification

## Purpose
Requirements introduced by change `testing-reliability`.

_Introduced by change `testing-reliability` (archived 2026-12-03)._

## Requirements

### Requirement: Validator timeout
The config MUST accept `validatorTimeoutMs` (a positive integer, default 600000). `runValidators` SHALL pass it to `exec`, and the default exec SHALL kill the process tree when it expires and resolve `{ exitCode: null, output: "<output so far>\nTimed out after <n>ms" }`, so the validator fails instead of hanging.

#### Scenario: Hanging validator times out
- **GIVEN** `validatorTimeoutMs` 200 and an exec that never resolves on its own but honors the timeout signal
- **WHEN** an implement attempt runs validators
- **THEN** the validator result is failed with output containing "Timed out after 200ms" within 2 s, and the run continues according to its mode

### Requirement: Orphan worktree pruning
`pruneWorktrees(root, { keepRunIds })` MUST remove every folder under `worktreesDir(root)` whose run id is not in `keepRunIds` (using `removeTaskWorktree`, so a linked `node_modules` is only unlinked), then run `git worktree prune`, and return the removed paths. At startup the server SHALL run it with `keepRunIds` set to the active run plus every run with a `paused` or `interrupted` state file.

#### Scenario: Orphan removed, paused kept
- **GIVEN** worktree folders for run `old` (no state file) and run `p` (a paused state file)
- **WHEN** the server starts
- **THEN** `old`'s folder is gone, `p`'s folder remains, and the repo's own `node_modules` is untouched

### Requirement: Log retention
The config MUST accept `retentionDays` (an integer ≥ 0, default 90; 0 = keep forever). `pruneRuns(root, now)` SHALL delete `.jsonl`/`.state.json` pairs whose run started more than `retentionDays` ago, except runs whose state is `paused` or `interrupted`, and return their ids. It SHALL only run when the user asks (an API call).

#### Scenario: Old runs pruned, paused kept
- **GIVEN** `retentionDays` 30, run A started 40 days ago, run B 40 days ago but paused, and run C 5 days ago
- **WHEN** `pruneRuns` runs
- **THEN** only A's files are deleted

### Requirement: Performance smoke
`parseTasks` on a generated 500-task file, `summarize` on a generated 10,000-event log, and rendering Implement with 200 tasks in jsdom MUST each complete in under 1 second.

#### Scenario: Smoke timings
- **WHEN** the perf smoke tests run
- **THEN** each measured duration is below 1000 ms
