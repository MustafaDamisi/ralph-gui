# api (delta for add-developer-hub)

## ADDED Requirements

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
