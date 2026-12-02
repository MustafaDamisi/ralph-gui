# api Specification

## Purpose
The local HTTP API and Server-Sent Events stream that the UI uses.

_Introduced by change `build-ralph-gui` (archived 2026-12-02)._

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
The API MUST provide `POST /api/plan` with `{ idea }` (starts a plan run), `POST /api/runs` with `{ change, taskIds, mode: "single" | "loop" }` (starts an implement run), `POST /api/validate` (runs validators only), `POST /api/runs/:id/stop`, and `GET /api/runs/:id/events` as an SSE stream of runner events. Only one run MAY be active at a time; starting another SHALL return 409.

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

### Requirement: Plan run
`POST /api/plan` MUST run Claude once with a planning prompt (the `/ralphy-plan` procedure bundled in the tool, the user's idea, and `openspec/project.md` if it exists) and allowed tools limited to `Read`, `Write`, `Edit`, `Glob`, `Grep`, with no `Bash`. After it finishes, the response events SHALL include the list of change folders that are new compared to before the run.

#### Scenario: Plan has no shell
- **WHEN** the plan run args are built
- **THEN** the `--allowedTools` values contain no entry starting with "Bash"

#### Scenario: New change reported
- **GIVEN** a fake Claude that creates `openspec/changes/new-thing/tasks.md`
- **WHEN** the plan run finishes
- **THEN** the `run_finished` event lists `newChanges: ["new-thing"]`
