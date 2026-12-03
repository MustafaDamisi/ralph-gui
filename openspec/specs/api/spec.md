# api Specification

## Purpose
The local HTTP API and Server-Sent Events stream that the UI uses.

_Introduced by change `build-ralph-gui` (archived 2026-12-02)._ _Updated by `testing-reliability` (2026-12-03)._ _Updated by `workflow-ux` (2026-12-03)._ _Updated by `history-cost` (2026-12-03)._ _Updated by `ai-commit` (2026-12-03)._ _Updated by `pause-resume` (2026-12-03)._ _Updated by `add-parallel-agents` (2026-12-02)._ _Updated by `add-built-in-terminal` (2026-12-02)._ _Updated by `add-quick-actions` (2026-12-02)._ _Updated by `add-developer-hub` (2026-12-02)._ _Updated by `add-review-and-undo` (2026-12-02)._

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

### Requirement: Git setup endpoints
The API MUST provide:
- `POST /api/git/init` → `initRepository` for the current root, returning the workspace
- `GET /api/git/initial-commit/preview` → the first-commit preview
- `POST /api/git/initial-commit` with `{ name?, email?, confirmSuspicious? }` → `{ commit }`

Errors from these functions SHALL return 400 with the message, and the POST endpoints SHALL return 409 while a run is active.

#### Scenario: Init, preview, commit
- **GIVEN** the app on a plain temp folder with `src/a.ts`
- **WHEN** `POST /api/git/init`, then `GET /api/git/initial-commit/preview`, then `POST /api/git/initial-commit` with name and email are called
- **THEN** they return 200; the preview lists `src/a.ts`; the commit response has a 40-character hash; and `GET /api/workspace` reports `isolation: "branch"`

#### Scenario: Init twice
- **GIVEN** a repo with commits
- **WHEN** `POST /api/git/init` is called
- **THEN** status is 400

### Requirement: Open endpoint
`POST /api/open` with `{ target: "terminal" | "editor" | "folder" }` MUST spawn the launch command for the current root through an injectable launcher and return `{ ok: true }`. An unknown target SHALL return 400, and a launch failure SHALL return 500 with the message.

#### Scenario: Open editor
- **GIVEN** an injected launcher spy and config `editor: "cursor"`
- **WHEN** `POST /api/open` is called with `{ target: "editor" }`
- **THEN** status is 200 and the spy received the editor command with `cwd` equal to the root

#### Scenario: Unknown target
- **WHEN** `POST /api/open` is called with `{ target: "calc" }`
- **THEN** status is 400

### Requirement: Model on run endpoints
`POST /api/plan`, `POST /api/runs` and `POST /api/reviews/:id/tasks/:taskId/retry` MUST accept an optional `model` string. An invalid model id SHALL return 400 before any run starts.

#### Scenario: Invalid model
- **WHEN** `POST /api/runs` is called with `model: "opus; rm -rf /"`
- **THEN** status is 400 and no run is active

### Requirement: Session token
On start, the server MUST generate a random 32-byte hex token, returned by `GET /api/session` as `{ token }` (no CORS headers). Every `/api/terminals` endpoint SHALL require that token, in the `X-Ralph-Token` header (or `?token=` for the event stream), compared in constant time. A missing or wrong token SHALL return 401.

#### Scenario: Token required
- **WHEN** `POST /api/terminals` is called without a token, then with a wrong token, then with the token from `GET /api/session`
- **THEN** the statuses are 401, 401 and 201

#### Scenario: Token changes per start
- **WHEN** two app instances are created
- **THEN** their tokens differ and each is 64 hex characters

### Requirement: Terminal endpoints
The API MUST provide:
- `POST /api/terminals` `{ cols, rows }` → 201 `{ id, cwd }`
- `GET /api/terminals` → the open sessions
- `GET /api/terminals/:id/stream?token=&from=` → SSE of `{ type: "data", data }` and `{ type: "exit", code }` events with ids
- `POST /api/terminals/:id/input` `{ data }`
- `POST /api/terminals/:id/resize` `{ cols, rows }`
- `DELETE /api/terminals/:id`

Unknown ids SHALL return 404. When the PTY module is unavailable, creation SHALL return 503 with the install hint.

#### Scenario: Round trip
- **GIVEN** a fake PTY that echoes its input
- **WHEN** a session is created, `input` is posted with `"echo hi\r"`, and the stream is read until an `exit` event is sent by the fake
- **THEN** the stream contains a `data` event with `echo hi` and then an `exit` event

#### Scenario: Unavailable
- **GIVEN** a PTY loader that throws
- **WHEN** `POST /api/terminals` is called with a valid token
- **THEN** the status is 503 and the error mentions how to install the terminal module

### Requirement: Agents on implement runs
`POST /api/runs` MUST accept an optional `agents` integer from 1 to 4. Other values SHALL return 400. With `agents > 1`, a workspace without branch isolation SHALL return 400 with a message mentioning "branch isolation" before any run starts.

#### Scenario: Invalid agents
- **WHEN** `POST /api/runs` is called with `agents: 5`, and then with `agents: 1.5`
- **THEN** both return 400

#### Scenario: Parallel needs git
- **GIVEN** a workspace that is not a git repo
- **WHEN** `POST /api/runs` is called with `agents: 2`
- **THEN** status is 400 and the error mentions "branch isolation"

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

### Requirement: AI commit endpoints
The API MUST provide:
- `GET /api/git/status` → `{ branch, uncommitted, files: [{ path, status, excluded? }] }`, where `excluded: true` marks likely-secret files.
- `POST /api/git/commit/preview` with `{ files?: string[], model?: string }` → `{ message, files, excluded, diffStat, model: string | null, modelSource: "picker" | "settings" | "default", costUsd, runId }`. It waits for the commit-message run (60 s timeout).
- `POST /api/git/commit` with `{ message, files }` → `{ commit }`. It never calls Claude.

Both POSTs SHALL return 409 while a run is active, and 400 when HEAD is detached, the branch is a `ralph/` review branch, the repo has no commits, the file list is empty, or (for commit) a selected file is no longer dirty or the message is empty. An invalid model id SHALL be 400. Hook failures SHALL be 400 with the hook output.

#### Scenario: Preview then commit an edited message
- **GIVEN** a repo with dirty `a.txt` and `b.txt`, and a fake Claude answering "feat: x\n\n- y"
- **WHEN** preview is called, then commit with message "fix: edited" and files `["a.txt"]`
- **THEN** preview returns "feat: x\n\n- y" with a cost, and HEAD's subject is "fix: edited" with only `a.txt` committed

#### Scenario: Refusals
- **WHEN** preview is called on a `ralph/x` branch, with an empty selection, and while a run is active
- **THEN** the statuses are 400, 400 and 409, and the fake Claude was never spawned

#### Scenario: Secrets never reach Claude
- **GIVEN** dirty `.env` and `src/a.ts`
- **WHEN** preview is called for all files
- **THEN** the fake Claude's prompt does not contain ".env" contents, and the response lists `.env` in `excluded`

### Requirement: History query endpoints
`GET /api/history` MUST accept the filters from the history spec and return `{ runs, totals, totalCount }`. Without parameters it SHALL behave as today (newest 50 runs with totals, plus `totalCount`). A bad date, a bad sort or `limit` above 200 SHALL return 400. The API SHALL also provide `GET /api/history/export?format=csv|json&<filters>` (with `Content-Disposition: attachment`), `GET /api/history/stats?<filters>`, and `DELETE /api/runs/:id` (404 when unknown, 409 when it is the active run).

#### Scenario: Validation
- **WHEN** `/api/history` is called with `from=yesterday`, with `sort=size`, and with `limit=500`
- **THEN** each returns 400

#### Scenario: Export download
- **WHEN** `GET /api/history/export?format=csv` is called
- **THEN** the status is 200, `Content-Type` starts with `text/csv`, and `Content-Disposition` names a `.csv` file

### Requirement: Task endpoints
The API MUST provide:
- `PATCH /api/changes/:name/tasks/:taskId` with `{ title?, body? }`
- `POST /api/changes/:name/tasks` with `{ title, body?, section? }` → 201 with the created task
- `DELETE /api/changes/:name/tasks/:taskId`, refused with 400 for a done task or a task in a pending review session
- `POST /api/changes/:name/tasks/:taskId/move` with `{ direction: "up" | "down" }`

All of them return 400 for invalid input, 404 for an unknown change or task, and 409 while any run is active. Responses SHALL include `warnings` for unknown `After:` ids, for dependents of a deleted task, and for an order that contradicts `After:`.

#### Scenario: Edit refused while running
- **GIVEN** an active run
- **WHEN** `PATCH /api/changes/demo/tasks/1.1` is called
- **THEN** status is 409 and `tasks.md` is unchanged

#### Scenario: Delete warns about dependents
- **GIVEN** task 2.1 with `After: 1.1`
- **WHEN** `DELETE /api/changes/demo/tasks/1.1` is called
- **THEN** status is 200 and `warnings` mention "2.1"

### Requirement: Prompt preview and extra instructions
`POST /api/plan/preview` with `{ idea }` → `{ prompt }`, and `POST /api/runs/preview` with `{ change, taskIds, mode, extraInstructions? }` → `{ prompt, taskId }` (the first selected open task), MUST use the same prompt builders and inputs as real runs. `POST /api/runs` SHALL accept `extraInstructions` (a string, at most 4,000 characters), which is appended as "## Extra instructions for this run" to every implement prompt of that run and never written to `tasks.md`. `POST /api/changes/:name/archive/preview` SHALL return the dry-run merge log without writing anything.

#### Scenario: Preview matches the real prompt
- **GIVEN** the same change, task and `extraInstructions` "prefer small functions"
- **WHEN** `POST /api/runs/preview` is called and then a real run starts
- **THEN** the previewed prompt equals, byte for byte, the prompt the fake Claude received on attempt 1 (and the same holds for a plan preview vs. a plan run)

#### Scenario: Archive preview writes nothing
- **WHEN** `POST /api/changes/demo/archive/preview` is called
- **THEN** it returns lines like "demo: ADDED X", and `openspec/specs` and the change folder are unchanged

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
