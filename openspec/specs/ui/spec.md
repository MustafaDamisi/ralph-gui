# ui Specification

## Purpose
The browser UI: app shell plus the Plan, Implement and Validate screens.

_Introduced by change `build-ralph-gui` (archived 2026-12-02)._ _Updated by `add-developer-hub` (2026-12-02)._ _Updated by `add-review-and-undo` (2026-12-02)._

## Requirements

### Requirement: App shell
The UI MUST show a header with the workspace root path (as the repo switcher), a change selector and the isolation status, and a left sidebar navigation (`role="tablist"`, vertical) with the tabs "Overview", "Plan", "Implement", "Review", "Validate", "History", "Specs" and "Settings", in that order. "Overview" SHALL be selected by default unless an active run is found on load (then its screen is selected). When the workspace has no OpenSpec folder, it SHALL show an "Initialize OpenSpec" button instead of the tabs.

#### Scenario: Tabs shown
- **GIVEN** a mocked API returning a workspace with `hasOpenSpec: true`
- **WHEN** the app renders
- **THEN** the tabs are exactly "Overview", "Plan", "Implement", "Review", "Validate", "History", "Specs", "Settings", in order, and "Overview" is selected

#### Scenario: Init offered
- **GIVEN** a mocked workspace with `hasOpenSpec: false`
- **WHEN** the app renders
- **THEN** a button "Initialize OpenSpec" is present and the tabs are not

### Requirement: Implement screen with mode switch
The Implement tab MUST list the selected change's tasks with their checkbox state and a selection checkbox (open tasks pre-selected), a mode control with options "Single pass" and "Loop until green" (default "Single pass"), and a "Run" button. While a run is active, "Run" SHALL be disabled and a "Stop" button SHALL be shown. Clicking Run SHALL `POST /api/runs` with the selected task ids and the chosen mode.

#### Scenario: Loop selected
- **GIVEN** a change with open tasks 1.1 and 1.2 and a mocked fetch
- **WHEN** the user picks "Loop until green" and clicks "Run"
- **THEN** fetch was called with `POST /api/runs` and body `{"change":"demo","taskIds":["1.1","1.2"],"mode":"loop"}`

#### Scenario: Running state
- **GIVEN** a run has started
- **THEN** "Run" is disabled and "Stop" is visible

### Requirement: Live output
While a run is active, the UI MUST subscribe to the run's SSE stream and append `log` events to an output panel, and SHALL show each task's status (`running`, `done`, `failed`, `blocked`) plus the attempt number and the run's total cost.

#### Scenario: Status updates
- **GIVEN** a mocked EventSource that emits `task_started` for 1.1 then `task_finished` with status `done`
- **WHEN** the events arrive
- **THEN** task 1.1 shows status "done"

### Requirement: Plan screen
The Plan tab MUST have a text area for the idea and a "Create plan" button. After a plan run finishes, it SHALL select the new change and show its `proposal.md`, spec files and `tasks.md` in editable text areas with a "Save" button per file.

#### Scenario: Create plan request
- **WHEN** the user types "add dark mode" and clicks "Create plan"
- **THEN** fetch was called with `POST /api/plan` and body `{"idea":"add dark mode"}`

### Requirement: Validate screen
The Validate tab MUST have a "Run validators" button and SHALL show each validator's id with a pass/fail badge and an expandable output.

#### Scenario: Results rendered
- **GIVEN** a mocked validate run emitting `validator_result` for `test` passed and `lint` failed
- **WHEN** the events arrive
- **THEN** "test" shows "pass" and "lint" shows "fail"

### Requirement: Review tab
The UI MUST show a fourth tab, "Review". It SHALL list the pending session's tasks, each with its id, title, decision pill, changed files with `+N −M` counts, and buttons "Accept", "Reject" and "Retry with note". Selecting a task SHALL show its unified diff, with added lines and removed lines styled differently. A "Merge into <baseBranch>" button SHALL be disabled until every task is accepted or rejected, and a "Discard run" button SHALL ask for confirmation in the page (not `window.confirm`) before calling the API. With no pending session, the tab SHALL show "Nothing to review".

#### Scenario: Merge enabled only when all decided
- **GIVEN** a mocked session with tasks 1.1 (accepted) and 1.2 (pending)
- **WHEN** the Review tab renders
- **THEN** "Merge into main" is disabled
- **AND** after the user clicks "Accept" on 1.2 (mocked API returns the updated session) it is enabled

#### Scenario: Diff rendered
- **GIVEN** a mocked diff text with lines `-a` and `+b`
- **WHEN** the user selects task 1.1
- **THEN** the `-a` line has class `del` and the `+b` line has class `add`

#### Scenario: Retry with note
- **WHEN** the user clicks "Retry with note" on 1.1, types "use a Map", picks "Loop until green" and confirms
- **THEN** fetch was called with `POST /api/reviews/s1/tasks/1.1/retry` and body `{"note":"use a Map","mode":"loop"}`

#### Scenario: Empty state
- **GIVEN** a workspace with `pendingReview: null`
- **WHEN** the Review tab is opened
- **THEN** it shows "Nothing to review"

### Requirement: Isolation status
The header MUST show the current isolation: "On branch ralph/<id> · review pending" when a review session is pending, and a warning "No undo: changes are made in place" when `isolation` is `"none"`. When an implement run is refused for a dirty tree, the Implement tab SHALL show the server's message.

#### Scenario: No-undo warning
- **GIVEN** a mocked workspace with `isolation: "none"`
- **WHEN** the app renders
- **THEN** the text "No undo" is present

### Requirement: Repo switcher
Clicking the root path in the header MUST open a panel listing the recent repos (from `GET /api/recent`) and a text field "Folder path" with an "Open" button. Choosing a recent entry or submitting a path SHALL call `POST /api/workspace/open`, then reload the workspace, select its first change, and show Overview. Errors (400/409) SHALL be shown in the panel, and the panel SHALL stay open.

#### Scenario: Open a recent repo
- **GIVEN** recent repos `C:\a` and `C:\b`
- **WHEN** the user opens the switcher and clicks `C:\b`
- **THEN** fetch was called with `POST /api/workspace/open` and body `{"path":"C:\\b"}`, and the header then shows the root returned by the server

#### Scenario: Error shown
- **GIVEN** `POST /api/workspace/open` responds 409 with `{ "error": "A run is already active" }`
- **WHEN** the user submits a path
- **THEN** the panel shows "A run is already active"

### Requirement: Overview screen
The Overview tab MUST show the branch (or "detached"), ahead/behind when there is an upstream, the number of uncommitted files, the last commits (short hash, subject, author, date), each open change with a `done/total` progress bar and a button that selects the change and opens Implement, the pending review with a link to the Review tab, and the recent runs. When `git` is null it SHALL say "Not a git repository".

#### Scenario: Overview content
- **GIVEN** a mocked overview with branch `main`, ahead 2, 3 uncommitted, change `demo` at 1/3 and a pending review
- **WHEN** the Overview tab renders
- **THEN** it shows "main", "↑2", "3 uncommitted", "demo" with "1/3", and a "Go to review" button
- **AND** clicking the "demo" open button selects `demo` and shows the Implement tab

### Requirement: History screen
The History tab MUST show the cost totals (today, last 7 days, all time) and a table of runs (started, kind, change, mode, status pill, duration, cost, tasks done/failed/blocked). Selecting a row SHALL load `GET /api/runs/:id/log` and replay the events into the same output panel used by Implement.

#### Scenario: Replay a run
- **GIVEN** a mocked history with run `r1` (`blocked`, $1.25) and a mocked log for `r1` containing a `log` event "hello from r1"
- **WHEN** the user selects the `r1` row
- **THEN** the totals show "$1.25", the row shows "blocked", and the output panel contains "hello from r1"

### Requirement: Settings screen
The Settings tab MUST show a form with:
- model (text, empty = default), max attempts per task (number), run budget USD (number)
- isolation (select "branch"/"none"), and checkpoint commits (checkbox, disabled when isolation is "branch")
- allowed tools (one per line)
- validators: a "Use detected validators" checkbox that, when checked, shows the detected list read-only and omits `validators` from the saved values; otherwise editable `id`/`command` rows with add/remove

"Save" SHALL `PUT /api/config` with only the fields that differ from the defaults. Warnings and server errors SHALL be shown, and "Reset to defaults" SHALL save `{}`.

#### Scenario: Save only changed fields
- **GIVEN** mocked defaults and an empty config
- **WHEN** the user sets max attempts to 3 and clicks "Save"
- **THEN** fetch was called with `PUT /api/config` and body `{"maxAttemptsPerTask":3}`

#### Scenario: Warning and error shown
- **GIVEN** `GET /api/config` returns a warning "Bash gives Claude unrestricted shell access", and `PUT /api/config` responds 400 with an error "runBudgetUsd must be a positive number"
- **WHEN** the Settings tab renders and the user clicks "Save"
- **THEN** both texts are visible

### Requirement: Specs screen
The Specs tab MUST list domains with requirement/scenario counts. Selecting a domain SHALL show its purpose and each requirement with its scenario names, plus a "Show markdown" toggle for the raw file. It SHALL be read-only.

#### Scenario: Browse a domain
- **GIVEN** a mocked index with domain `api` (2 requirements, 4 scenarios) and its details
- **WHEN** the user selects `api`
- **THEN** "Run endpoints" and its scenario "Events streamed" are shown, and no editable text area is present

### Requirement: Archive action
Implement (for the selected change) and Overview (per change) MUST offer "Archive change"; it SHALL be disabled while a run is active. It SHALL open a confirmation that lists the open task ids, each with a checkbox to allow it, and an "Archive" button that is disabled until every open task is allowed. Confirming SHALL `POST /api/changes/:name/archive` with `allowOpen`, stream the run into the output panel and, on `completed`, reload the workspace.

#### Scenario: Archive with an allowed open task
- **GIVEN** change `demo` where 1.1 is done and 9.1 is open
- **WHEN** the user clicks "Archive change", ticks "Allow 9.1" and clicks "Archive"
- **THEN** "Archive" was disabled before ticking, and fetch was called with `POST /api/changes/demo/archive` and body `{"allowOpen":["9.1"]}`
