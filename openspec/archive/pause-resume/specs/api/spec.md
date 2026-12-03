# api (delta for pause-resume)

## ADDED Requirements

### Requirement: Pause and resume endpoints
The API MUST provide:
- `POST /api/runs/:id/pause` with `{ now?: boolean }` → 200 `{ id, status: "pausing" | "paused" }`. 404 when unknown, 409 when the run is not running, 400 "pause is only supported for implement runs" for other kinds.
- `POST /api/runs/:id/resume` → 202 `{ runId }` (the same id). 404 when there's no state file, 409 when another run is active, 400 with the precondition message when resume is refused or the state file is corrupt.
- `GET /api/runs/:id/state` → the parsed state, or 404.
- `POST /api/runs/:id/discard` → deletes only the state file of a paused or interrupted run (400 for a running or finished run).
- `GET /api/runs/resumable` → the paused and interrupted runs of the current root, newest first, each `{ runId, status, change, mode, agents, totalCostUsd, remainingBudgetUsd, unfinished: [{ taskId, attemptsLeft }] }`.

A paused run SHALL NOT count as active, so other runs may start while one is paused.

#### Scenario: Pause, then resume through the API
- **GIVEN** an active implement run with a fake Claude that waits until released
- **WHEN** `POST /pause` is called, Claude is released, the events are read to `run_paused`, and `POST /resume` is called
- **THEN** pause returns 200, `GET /api/runs/resumable` listed the run while paused, resume returns 202 with the same id, and the events end with `run_finished`

#### Scenario: Error cases
- **WHEN** pause is called on a validate run, on an unknown id, and resume is called while another run is active
- **THEN** the statuses are 400, 404 and 409

#### Scenario: Paused run does not block others
- **GIVEN** a paused run
- **WHEN** `POST /api/validate` is called
- **THEN** status is 202
