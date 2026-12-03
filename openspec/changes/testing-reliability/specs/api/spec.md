# api (delta for testing-reliability)

## ADDED Requirements

### Requirement: Health endpoint
`GET /api/health` MUST return 200 `{ ok: true, version, claude: "ok" | "missing" }`, where `version` comes from `package.json` and `claude` from a cached `checkClaudeAvailable`. It needs no workspace and starts no run.

#### Scenario: Health
- **WHEN** `GET /api/health` is called
- **THEN** the status is 200 and `version` equals the `package.json` version

### Requirement: Body size limits
JSON bodies MUST be limited to 1 MB, except `PUT /api/changes/:name/files` (5 MB). Larger bodies SHALL be answered with 413 `{ error: "Request body too large (limit <n> MB)" }` before parsing.

#### Scenario: Oversized file write
- **WHEN** `PUT /api/changes/demo/files` is sent with a 6 MB body
- **THEN** the status is 413 and the file is unchanged

### Requirement: Maintenance endpoints
`POST /api/worktrees/prune` MUST return `{ removed }` (409 while a run is active) and `POST /api/runs/prune` SHALL return `{ deleted }` from `pruneRuns`.

#### Scenario: Prune via API
- **GIVEN** an orphan worktree folder
- **WHEN** `POST /api/worktrees/prune` is called
- **THEN** the response lists it and the folder is gone

### Requirement: Truncated payloads
`GET /api/reviews/:id/tasks/:taskId/diff` and `GET /api/runs/:id/log` MUST cap their payload at 2 MB of text, adding `truncated: true` and `fullUrl` (a raw download link) when cut. `GET /api/runs/:id/log?raw=1` SHALL stream the full `.jsonl` as a download.

#### Scenario: Big diff truncated
- **GIVEN** a task commit with a 3 MB diff
- **WHEN** its diff is requested
- **THEN** the response has `truncated: true` and its text is at most 2 MB
