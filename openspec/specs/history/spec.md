# history Specification

## Purpose
Summaries, cost totals and full replays of past runs, read from `.ralph/runs/*.jsonl`.

_Introduced by change `add-developer-hub` (archived 2026-12-02)._ _Updated by `history-cost` (2026-12-03)._

## Requirements

### Requirement: Run summaries
The system MUST summarize every `<root>/.ralph/runs/*.jsonl` file into `{ id, kind, mode?, change?, status, startedAt, finishedAt?, durationMs?, totalCostUsd, tasks: { done, failed, blocked, stopped } }`, newest `startedAt` first, at most 200 runs. `status` SHALL come from `run_finished`. A log without `run_finished` SHALL have status `"running"` if its id is the active run, otherwise `"incomplete"`. Lines that are not valid JSON SHALL be skipped, and a file whose first valid event is not `run_started` SHALL be ignored.

#### Scenario: Summary of a finished run
- **GIVEN** a log with `run_started` (implement, loop, change `demo`) at 10:00:00, two `task_finished` events (`done`, `blocked`), and `run_finished` (`blocked`, `totalCostUsd` 1.25) at 10:02:30
- **WHEN** summaries are read
- **THEN** the run has `status: "blocked"`, `durationMs: 150000`, `totalCostUsd: 1.25`, `tasks: { done: 1, failed: 0, blocked: 1, stopped: 0 }`

#### Scenario: Incomplete and corrupt logs
- **GIVEN** one log with `run_started` but no `run_finished`, one log whose first line is `not json` followed by a valid `run_started`, and one log starting with a `log` event
- **WHEN** summaries are read with no active run
- **THEN** the first is `"incomplete"`, the second is summarized normally, and the third is not listed

### Requirement: Cost totals
The system MUST report `totals: { today, last7Days, allTime }` in USD, summed from run summaries by `startedAt`, where "today" and "last 7 days" use the local calendar date of the injected `now`, and "last 7 days" includes today.

#### Scenario: Totals by age
- **GIVEN** `now` is 2026-12-10 12:00 local time, and runs costing 1 (today), 2 (3 days ago) and 4 (10 days ago)
- **WHEN** totals are computed
- **THEN** they are `{ today: 1, last7Days: 3, allTime: 7 }`

### Requirement: Run log replay
The system MUST return all events of a past run from its log file, in order, so the UI can replay its output. An unknown run id or an id that is not a plain file name SHALL be reported as not found.

#### Scenario: Replay
- **GIVEN** a finished run's log with 12 valid lines
- **WHEN** its events are requested
- **THEN** 12 events are returned in file order, the first is `run_started` and the last is `run_finished`

#### Scenario: Unsafe id
- **WHEN** events are requested for id `../../secrets`
- **THEN** it is reported as not found

### Requirement: Token capture
`parseStreamLine` MUST read `usage.input_tokens`, `usage.output_tokens`, `usage.cache_read_input_tokens` and `usage.cache_creation_input_tokens` from a `result` line when they are numbers, and the Claude result SHALL carry them. `attempt_finished` and `review_result` SHALL include the token fields that arrived and the model used. A field that did not arrive SHALL be absent, never 0. Unknown result fields SHALL be ignored.

#### Scenario: Tokens present
- **GIVEN** a fake result line with `usage: { input_tokens: 1200, output_tokens: 300 }`
- **WHEN** the attempt finishes
- **THEN** `attempt_finished` has `inputTokens: 1200`, `outputTokens: 300` and no cache fields

#### Scenario: Tokens absent
- **GIVEN** a result line without `usage`
- **WHEN** the attempt finishes
- **THEN** `attempt_finished` has no token fields

### Requirement: Task breakdown
A run summary MUST add `tasksBreakdown` (one entry per started task: `taskId`, `title`, `status`, `attempts`, `costUsd`, `durationMs`, and `inputTokens`/`outputTokens` when known), plus run-level `inputTokens`/`outputTokens` (sums when known) and `validatorFailures`, all computed from the log events. Existing summary fields SHALL be unchanged.

#### Scenario: Breakdown from the shared fixture
- **GIVEN** the fixture log with 3 tasks, 2 models and one reviewer verdict
- **WHEN** it is summarized
- **THEN** `tasksBreakdown` has 3 entries whose `costUsd` values add up to the run's `totalCostUsd` minus reviewer costs, and `validatorFailures` equals the failed `validator_result` count

### Requirement: Filtered history
`queryHistory(root, filters)` MUST filter by `change`, `kind`, `status`, `model`, `from`/`to` (inclusive local dates) and `q` (case-insensitive substring of the change, the run id or any task title), sort by `startedAt`, `cost` or `duration` in either direction (default `startedAt desc`), and paginate with `limit` (default 50, max 200) and `offset`, returning `{ runs, totals, totalCount }` where `totalCount` counts before pagination. `historyStats(root, filters)` SHALL return `successRate`, `avgCostPerTask`, `avgDurationMs`, `totalRuns`, `byModel`, `byChange` and `byStatus`.

#### Scenario: Filter, sort, page
- **GIVEN** 12 generated runs across 2 changes and 2 models
- **WHEN** queried with `change=a&model=haiku&sort=cost:desc&limit=2&offset=2`
- **THEN** only change `a` / model `haiku` runs are returned, ordered by cost descending, 2 of them, and `totalCount` is the full match count

#### Scenario: Fast enough
- **GIVEN** 200 generated run logs
- **WHEN** the first page is queried
- **THEN** it completes in under 1 second

### Requirement: Export and delete
CSV export MUST have the header `runId,change,kind,model,status,startedAt,taskId,taskTitle,taskStatus,attempts,costUsd,inputTokens,outputTokens,durationMs` and one row per task (one row with empty task columns for runs without tasks), with values quoted per RFC 4180. `deleteRun(root, id)` SHALL delete only `<id>.jsonl` and `<id>.state.json`.

#### Scenario: CSV rows
- **WHEN** the fixture is exported as CSV
- **THEN** there is a header plus 3 rows, and a title containing a comma is quoted

#### Scenario: Delete only run files
- **GIVEN** a run with a log, a state file and a pending review session
- **WHEN** it is deleted
- **THEN** the log and state file are gone and the review session file and branch still exist
