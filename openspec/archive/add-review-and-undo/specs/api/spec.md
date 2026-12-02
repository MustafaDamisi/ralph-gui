# api (delta for add-review-and-undo)

## ADDED Requirements

### Requirement: Review endpoints
The API MUST provide:
- `GET /api/reviews` → the sessions, newest first, each without diff text
- `GET /api/reviews/:id` → the session with per-task `files` (numstat)
- `GET /api/reviews/:id/tasks/:taskId/diff` → `{ text }` with the unified diff
- `POST /api/reviews/:id/tasks/:taskId/accept`
- `POST /api/reviews/:id/tasks/:taskId/reject`
- `POST /api/reviews/:id/tasks/:taskId/retry` with `{ note, mode: "single" | "loop" }` → `{ runId }`
- `POST /api/reviews/:id/merge`
- `POST /api/reviews/:id/discard`

Mutating review endpoints SHALL return 409 while a run is active, 409 on git conflicts (with `{ error, conflict: true }`), 404 for an unknown session or task, and 400 for a session that is no longer `pending`.

#### Scenario: Busy while running
- **GIVEN** an active run (fake Claude that never exits)
- **WHEN** `POST /api/reviews/:id/merge` is called
- **THEN** status is 409

#### Scenario: Unknown task
- **WHEN** `POST /api/reviews/:id/tasks/9.9/accept` is called for an existing session
- **THEN** status is 404

#### Scenario: Conflict reported
- **GIVEN** a session where rejecting 1.1 conflicts
- **WHEN** `POST /api/reviews/:id/tasks/1.1/reject` is called
- **THEN** status is 409 and the body has `conflict: true`

## MODIFIED Requirements

### Requirement: Run endpoints
The API MUST provide `POST /api/plan` with `{ idea }` (starts a plan run), `POST /api/runs` with `{ change, taskIds, mode: "single" | "loop" }` (starts an implement run), `POST /api/validate` (runs validators only), `POST /api/runs/:id/stop`, and `GET /api/runs/:id/events` as an SSE stream of runner events. Only one run MAY be active at a time; starting another SHALL return 409. **In branch mode, `POST /api/runs` SHALL return 400 with the precondition message when the working tree is dirty, HEAD is detached or the repo has no commits. `GET /api/workspace` SHALL include `isolation` (the effective mode) and `pendingReview` (`{ id, branch, baseBranch }` or `null`).**

#### Scenario: Invalid mode
- **WHEN** `POST /api/runs` is called with `mode: "forever"`
- **THEN** status is 400

#### Scenario: One run at a time
- **GIVEN** a run is active (fake Claude that never exits)
- **WHEN** `POST /api/runs` is called again
- **THEN** status is 409

#### Scenario: Events streamed
- **GIVEN** a single-pass run with a fake Claude
- **WHEN** a client reads `GET /api/runs/:id/events`
- **THEN** it receives `text/event-stream` data that includes `run_started` and `run_finished`

#### Scenario: Dirty tree rejected
- **GIVEN** a git workspace with an uncommitted change
- **WHEN** `POST /api/runs` is called
- **THEN** status is 400 and the error contains "commit or stash"
