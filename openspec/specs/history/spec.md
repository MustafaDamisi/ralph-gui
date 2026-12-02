# history Specification

## Purpose
Summaries, cost totals and full replays of past runs, read from `.ralph/runs/*.jsonl`.

_Introduced by change `add-developer-hub` (archived 2026-12-02)._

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
