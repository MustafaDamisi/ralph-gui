# history (delta for history-cost)

## ADDED Requirements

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
