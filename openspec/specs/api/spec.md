# api Specification

## Purpose
The local HTTP API and Server-Sent Events stream that the UI uses.

_Introduced by change `build-ralph-gui` (archived 2026-12-02)._ _Updated by `add-developer-hub` (2026-12-02)._ _Updated by `add-review-and-undo` (2026-12-02)._

## Requirements

### Requirement: Local-only server
The server MUST listen on `127.0.0.1` only (default port 4317, overridable with `--port`) and SHALL reject requests whose `Host` header is not `127.0.0.1:<port>` or `localhost:<port>` with status 403.

#### Scenario: Foreign host rejected
- **WHEN** `GET /api/workspace` is sent with `Host: evil.example`
- **THEN** the response status is 403

### Requirement: Workspace endpoints
The API MUST provide:
- `GET /api/workspace` → the `openWorkspace` result for the current root
- `POST /api/workspace/init` → runs `initOpenSpec`, returns the refreshed workspace
- `GET /api/changes/:name` → `{ proposal, tasks: parseTasks(...), specs: [{path, content}] }`
- `PUT /api/changes/:name/files` with `{ path, content }` → writes a file only if `path` resolves inside `openspec/changes/:name/`

#### Scenario: Read a change
- **GIVEN** a workspace with change `demo` holding 2 tasks
- **WHEN** `GET /api/changes/demo` is called
- **THEN** status is 200 and `tasks` has length 2

#### Scenario: Path traversal blocked
- **WHEN** `PUT /api/changes/demo/files` is called with `path: "../../package.json"`
- **THEN** status is 400 and `package.json` is unchanged

### Requirement: Run endpoints
The API MUST provide `POST /api/plan` with `{ idea }` (starts a plan run), `POST /api/runs` with `{ change, taskIds, mode: "single" | "loop" }` (starts an implement run), `POST /api/validate` (runs validators only), `POST /api/runs/:id/stop`, and `GET /api/runs/:id/events` as an SSE stream of runner events. Only one run MAY be active at a time; starting another SHALL return 409. In branch mode, `POST /api/runs` SHALL return 400 with the precondition message when the working tree is dirty, HEAD is detached or the repo has no commits. `GET /api/workspace` SHALL include `isolation` (the effective mode) and `pendingReview` (`{ id, branch, baseBranch }` or `null`).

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

### Requirement: Plan run
`POST /api/plan` MUST run Claude once with a planning prompt (the `/ralphy-plan` procedure bundled in the tool, the user's idea, and `openspec/project.md` if it exists) and allowed tools limited to `Read`, `Write`, `Edit`, `Glob`, `Grep`, with no `Bash`. After it finishes, the response events SHALL include the list of change folders that are new compared to before the run.

#### Scenario: Plan has no shell
- **WHEN** the plan run args are built
- **THEN** the `--allowedTools` values contain no entry starting with "Bash"

#### Scenario: New change reported
- **GIVEN** a fake Claude that creates `openspec/changes/new-thing/tasks.md`
- **WHEN** the plan run finishes
- **THEN** the `run_finished` event lists `newChanges: ["new-thing"]`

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

### Requirement: Switchable workspace
The server MUST hold a current workspace root, initialised from the CLI `repoPath` and recorded in the recent list at startup. Every endpoint SHALL use the current root at request time. The API MUST provide:
- `GET /api/recent` → the recent list
- `POST /api/workspace/open` with `{ path }` → switches the current root and returns the new workspace (same shape as `GET /api/workspace`)

Opening SHALL return 400 when `path` is not an existing directory, and 409 while a run is active. Past runs SHALL keep the root they ran in, so their events stay readable after a switch.

#### Scenario: Switch repos
- **GIVEN** the app started on repo A, and repo B with change `other`
- **WHEN** `POST /api/workspace/open` is called with B's path
- **THEN** status is 200, `GET /api/workspace` reports root B with changes `["other"]`, and `GET /api/recent` lists B first, then A

#### Scenario: Bad path
- **WHEN** `POST /api/workspace/open` is called with a path that does not exist
- **THEN** status is 400 and the current root is unchanged

#### Scenario: Busy
- **GIVEN** an active run (fake Claude that never exits)
- **WHEN** `POST /api/workspace/open` is called
- **THEN** status is 409

### Requirement: Hub read endpoints
The API MUST provide:
- `GET /api/overview` → the project overview
- `GET /api/history` → `{ runs, totals }`
- `GET /api/runs/:id/log` → `{ events }` for any run with a log file (404 if not found)
- `GET /api/specs` → the spec index summaries
- `GET /api/specs/:domain` → `{ domain, purpose, requirements, content }` (404 if not found)

None of these SHALL modify the workspace.

#### Scenario: History after a run
- **GIVEN** a finished single-pass run with a fake Claude reporting cost 0.25
- **WHEN** `GET /api/history` is called
- **THEN** `runs[0]` has that run's id, `kind: "implement"` and `totalCostUsd: 0.25`, and `totals.allTime` is 0.25

#### Scenario: Log of a past run after restart
- **GIVEN** a finished run, and a new app instance for the same root
- **WHEN** `GET /api/runs/:id/log` is called on the new instance
- **THEN** status is 200 and the events start with `run_started` and end with `run_finished`

#### Scenario: Unknown spec domain
- **WHEN** `GET /api/specs/nope` is called
- **THEN** status is 404

### Requirement: Config endpoints
The API MUST provide `GET /api/config` → `{ values, effective, defaults, detectedValidators, warnings }`:
- `values` is the file's object, or `{}` when there is no file
- `effective` is the merged config, and `defaults` the defaults
- `detectedValidators` are the validators found in `package.json`
- `warnings` come from `configWarnings`

`PUT /api/config` with a values object MUST call `writeConfig` and return the new `GET /api/config` body. Validation errors return 400 with the message, and 409 while a run is active.

#### Scenario: Save settings
- **WHEN** `PUT /api/config` is called with `{ "runBudgetUsd": 2 }`
- **THEN** status is 200, `effective.runBudgetUsd` is 2 and `values` is `{ "runBudgetUsd": 2 }`

#### Scenario: Bypass refused
- **WHEN** `PUT /api/config` is called with `{ "permissionMode": "bypassPermissions" }`
- **THEN** status is 400, the error mentions `permissionMode`, and `.ralph/config.json` is unchanged

### Requirement: Archive endpoint
`POST /api/changes/:name/archive` with an optional `{ allowOpen: string[] }` MUST start an archive run and return `{ runId }` with status 202. It SHALL return 404 for an unknown change, 400 for an invalid body, and 409 while another run is active. While the archive run is active, other runs SHALL be refused with 409.

#### Scenario: Archive through the API
- **GIVEN** change `demo` with all tasks done and passing validators
- **WHEN** `POST /api/changes/demo/archive` is called and its events are read to the end
- **THEN** status is 202, the events end with `run_finished` status `completed`, and `GET /api/workspace` no longer lists `demo`

#### Scenario: Unknown change
- **WHEN** `POST /api/changes/nope/archive` is called
- **THEN** status is 404
