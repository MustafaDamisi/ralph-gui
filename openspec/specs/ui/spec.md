# ui Specification

## Purpose
The browser UI: app shell plus the Plan, Implement and Validate screens.

_Introduced by change `build-ralph-gui` (archived 2026-12-02)._ _Updated by `testing-reliability` (2026-12-03)._ _Updated by `workflow-ux` (2026-12-03)._ _Updated by `history-cost` (2026-12-03)._ _Updated by `ai-commit` (2026-12-03)._ _Updated by `pause-resume` (2026-12-03)._ _Updated by `add-parallel-agents` (2026-12-02)._ _Updated by `add-built-in-terminal` (2026-12-02)._ _Updated by `add-reviewer-agent` (2026-12-02)._ _Updated by `add-quick-actions` (2026-12-02)._ _Updated by `add-developer-hub` (2026-12-02)._ _Updated by `add-review-and-undo` (2026-12-02)._

## Requirements

### Requirement: App shell
The UI MUST show a header with the workspace root path (as the repo switcher), a change selector and the isolation status, and a left sidebar navigation (`role="tablist"`, vertical) with the tabs "Overview", "Plan", "Implement", "Review", "Validate", "History", "Specs", "Settings" and "Terminal", in that order. "Overview" SHALL be selected by default unless an active run is found on load (then its screen is selected). When the workspace has no OpenSpec folder, it SHALL show an "Initialize OpenSpec" button instead of the tabs.

#### Scenario: Tabs shown
- **GIVEN** a mocked API returning a workspace with `hasOpenSpec: true`
- **WHEN** the app renders
- **THEN** the tabs are exactly "Overview", "Plan", "Implement", "Review", "Validate", "History", "Specs", "Settings", "Terminal", in order, and "Overview" is selected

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

### Requirement: Git setup on Overview
When the overview's `git` is null, the Overview MUST show "Initialize git". After it succeeds (or when the repo has no commits), it SHALL show the preview, listing the files (first 200, with a total count) and highlighting suspicious ones, then:
- Name and Email fields when `identity` is null.
- An "I checked these files" checkbox when any are suspicious.
- A "Make first commit" button, disabled until the required fields and checkbox are filled.

After the commit, the workspace SHALL be reloaded.

#### Scenario: Secrets must be confirmed
- **GIVEN** a mocked preview with files `src/a.ts`, `config/prod.key`, suspicious `["config/prod.key"]` and identity null
- **WHEN** the user fills Name and Email
- **THEN** "Make first commit" is still disabled until "I checked these files" is ticked, and clicking it sends `POST /api/git/initial-commit` with body `{"name":"Dev","email":"dev@example.com","confirmSuspicious":true}`

### Requirement: Model picker
Plan, Implement and the Review retry form MUST show a model control with the options "Default (<configured model or Claude Code default>)", "Opus", "Sonnet", "Haiku" and "Custom…" (which shows a text field). Non-default choices SHALL send `model` (`opus`, `sonnet`, `haiku` or the custom text) with the run request, and the default sends no `model`. The last choice SHALL be remembered in `localStorage` per workspace root. History rows SHALL show the run's model, or "default".

#### Scenario: Haiku for a run
- **GIVEN** the Implement screen with open tasks 1.1 and 1.2
- **WHEN** the user picks "Haiku" and clicks "Run"
- **THEN** the request body is `{"change":"demo","taskIds":["1.1","1.2"],"mode":"single","model":"haiku"}`
- **AND** after re-rendering the screen for the same root, "Haiku" is still selected

### Requirement: Open in buttons
The header MUST offer an "Open in…" menu with "Terminal", "Editor" and "Folder", each calling `POST /api/open` with the matching target and showing an error message on failure.

#### Scenario: Open terminal
- **WHEN** the user opens "Open in…" and clicks "Terminal"
- **THEN** fetch was called with `POST /api/open` and body `{"target":"terminal"}`

### Requirement: Reviewer in the UI
Settings MUST offer a "Reviewer" select (Off / Advisory / Blocking) and a "Reviewer model" field. The run output SHALL show each `review_result` as a line such as `Review 1.1 (attempt 2): changes requested, 1 high, 2 low`. The Review tab SHALL list a task's stored reviewer findings (severity pill, file:line, message) under its files.

#### Scenario: Findings in the Review tab
- **GIVEN** a mocked review session whose task 1.1 has `review: { verdict: "changes_requested", findings: [{ severity: "high", file: "src/a.ts", line: 3, message: "missing scenario X" }] }`
- **WHEN** the Review tab renders
- **THEN** the 1.1 row shows "high", "src/a.ts:3" and "missing scenario X"

#### Scenario: Review line in the log
- **WHEN** the Implement screen receives `review_result` with `changes_requested`, one `high` and two `low` findings for task 1.1 attempt 2
- **THEN** the output panel contains "Review 1.1 (attempt 2): changes requested, 1 high, 2 low"

### Requirement: Terminal screen
The Terminal tab MUST list open sessions as sub-tabs, with a "New terminal" button (disabled at 4 sessions) and a close button per session. On first opening, it SHALL fetch the token, list existing sessions and reattach to them (replay), or create one if there are none. Keystrokes SHALL be sent as `input`, and size changes as `resize`. On `exit` the session's sub-tab SHALL show "[process exited with code N]". A 503 or 403 SHALL show the server's message instead of a terminal.

#### Scenario: New terminal sends the token
- **GIVEN** a mocked session token "t0k" and no open sessions
- **WHEN** the Terminal tab is opened
- **THEN** fetch was called with `POST /api/terminals` and header `X-Ralph-Token: t0k`, and the stream URL contains `token=t0k`

#### Scenario: Unavailable message
- **GIVEN** `POST /api/terminals` responds 503 with `{ "error": "Terminal unavailable: run npm install @lydell/node-pty" }`
- **WHEN** the Terminal tab is opened
- **THEN** that message is shown and no terminal view is created

### Requirement: Parallel agents on Implement
The Implement screen MUST show an "Agents" control with the values 1–4 (default 1), disabled with an explanation when the workspace isolation is not `"branch"`. Values above 1 SHALL add `agents` to the run request. During a run, every running task SHALL show "running", the output panel SHALL prefix lines with `[<task id>]` when more than one task has run, and a "Show" filter (All, or one task) SHALL limit the panel to that task's lines. The `conflict` status SHALL have its own pill.

#### Scenario: Two agents requested
- **GIVEN** isolation `"branch"` and open tasks 1.1 and 1.2
- **WHEN** the user sets Agents to 2 and clicks "Run"
- **THEN** the request body is `{"change":"demo","taskIds":["1.1","1.2"],"mode":"single","agents":2}`

#### Scenario: Filtered output
- **GIVEN** a run emitting `log` "from one" for 1.1 and "from two" for 1.2, with both tasks started
- **WHEN** the user picks "1.2" in "Show"
- **THEN** the output panel contains "[1.2] from two" and not "from one"

#### Scenario: Disabled without branch isolation
- **GIVEN** a workspace with isolation `"none"`
- **WHEN** the Implement screen renders
- **THEN** the Agents control is disabled and explains that parallel agents need git

### Requirement: Pause and resume controls
While an implement run is active, Implement MUST show "Pause" next to "Stop". After Pause it shows "Pausing after the current attempt…" with a "Pause now" button. "Stop" SHALL ask for confirmation in the page; "Pause" SHALL NOT. When `GET /api/runs/resumable` lists a run for the selected change, Implement SHALL show its remaining budget, the attempts left per unfinished task, and "Resume" / "Discard" buttons (Discard asks for confirmation). Overview SHALL show a banner for each paused or interrupted run with the same buttons. `useRun` SHALL handle `run_paused`/`run_resumed`, and on resume SHALL keep the earlier task statuses and cost instead of resetting them.

#### Scenario: Pause then resume
- **GIVEN** a running implement run on the Implement screen
- **WHEN** the user clicks "Pause", the server emits `run_paused`, and the user clicks "Resume"
- **THEN** fetch was called with `POST /api/runs/r1/pause` and then `POST /api/runs/r1/resume`, the "Pausing after the current attempt…" text was shown in between, and tasks marked `done` before the pause still show `done` after resume

#### Scenario: Stop asks, Pause does not
- **WHEN** the user clicks "Stop"
- **THEN** no request is sent until "Yes, stop" is clicked, while clicking "Pause" sends `POST /pause` immediately

#### Scenario: Interrupted banner
- **GIVEN** `GET /api/runs/resumable` returns an interrupted run for change `demo` with $3.80 remaining
- **WHEN** Overview renders
- **THEN** a banner mentions "interrupted", "demo" and "$3.80", with "Resume" and "Discard" buttons

### Requirement: Commit dialog
When the overview's `git.uncommitted` is above 0, the Repository card MUST show "Commit with AI". It opens a dialog with:
- the dirty files as checkboxes (all checked except excluded files, which are labeled "excluded from AI preview");
- a model control (Default / Opus / Sonnet / Haiku / Custom) with the line "Using <model> (<source>)";
- "Generate message", an editable message textarea, "Regenerate", and the cost of the last preview;
- "Commit" (disabled until a message exists) and "Cancel";
- the note "Hooks will run. Nothing is committed until you click Commit.", plus a warning when the fallback identity will be used.

The subject line SHALL show its length and turn into a warning above 72 characters (not blocked). After a commit, Overview SHALL reload.

#### Scenario: Edit and commit selected files
- **GIVEN** dirty `a.txt` and `b.txt` and a mocked preview answering "feat: x"
- **WHEN** the user unticks `b.txt`, clicks "Generate message", changes the text to "fix: y" and clicks "Commit"
- **THEN** preview was called with `{"files":["a.txt"]}` and commit with body `{"message":"fix: y","files":["a.txt"]}`

#### Scenario: Hidden when clean, Cancel commits nothing
- **GIVEN** `uncommitted: 0`, then separately an open dialog
- **WHEN** the screen renders, and the user clicks "Cancel"
- **THEN** there is no "Commit with AI" button in the first case, and no commit request in the second

### Requirement: History search and detail
The History tab MUST show:
- a search box and filters (Change, Kind, Status, Model, From, To), persisted in `localStorage` per repo;
- sortable Started/Cost/Duration headers, Prev/Next pagination with "Showing X–Y of Z";
- a stats strip (success rate, average cost per completed task, total runs, cost by model as a short list), and the existing totals card plus "This change" when a change filter is set.

Selecting a run SHALL open a detail panel with the task breakdown (cost, attempts, duration, tokens when known), validator failures, reviewer verdicts, the log replay, "Export" (CSV/JSON of the current filter) and "Delete run" (with confirmation). Output that was cut SHALL show "Output truncated". "No runs match these filters" with "Clear filters" SHALL be distinct from "No runs yet".

#### Scenario: Filters call the API
- **WHEN** the user types "landing" in search and picks Status "blocked"
- **THEN** fetch was called with a `/api/history?` URL containing `q=landing` and `status=blocked`

#### Scenario: Detail shows the breakdown
- **GIVEN** a mocked history whose run has a `tasksBreakdown` with task 1.2 at $0.40 over 3 attempts
- **WHEN** the run is selected
- **THEN** the detail panel shows "1.2", "$0.40" and "3"

#### Scenario: Empty states
- **GIVEN** a mocked empty result with `totalCount: 0` while a filter is active
- **WHEN** History renders
- **THEN** it shows "No runs match these filters" and a "Clear filters" button

### Requirement: Task editing on Implement
Clicking a task on Implement MUST expand it to show its body and an "Edit" form (Title, Body). Implement SHALL also offer "Add task" (with a section select), Up/Down buttons, and "Delete" (confirmation, plus a second confirmation listing dependents). Server warnings SHALL be shown inline. All of these SHALL be disabled while a run is active.

#### Scenario: Edit and save
- **WHEN** the user expands task 1.1, changes its title to "Better title" and clicks "Save"
- **THEN** fetch was called with `PATCH /api/changes/demo/tasks/1.1` and body `{"title":"Better title","body":…}`, and the list reloads

#### Scenario: Add gets the next id
- **GIVEN** the server answers the add request with task id 1.3
- **WHEN** the user adds "New task"
- **THEN** task "1.3 New task" appears in the list

### Requirement: View prompt and extra instructions
Plan, Implement and the Retry form MUST offer "View prompt", which opens a read-only modal (closed with Esc) with the exact previewed prompt and a "Copy" button. Implement SHALL have an "Extra instruction (this run only)" textarea whose text is sent as `extraInstructions`, plus a "Save to task" button that writes it into the selected task's body through `PATCH`.

#### Scenario: Extra instruction sent
- **WHEN** the user types "prefer small functions" and clicks "Run"
- **THEN** the run request body contains `"extraInstructions":"prefer small functions"`

### Requirement: Run finished signals
While a run is active, the document title MUST be "▶ Running… — Ralph GUI", and when it finishes "✓ Done — Ralph GUI" or "✗ <Status> — Ralph GUI" until the tab becomes visible again. With the Settings toggle "Notify when a run finishes" on (stored in `localStorage`, off by default, asking permission when switched on), a hidden tab SHALL get one browser notification "Ralph GUI — <kind> run <status> — <change> — $<cost>" that focuses the tab when clicked.

#### Scenario: Title and notification
- **GIVEN** a mocked Notification with permission "granted", the toggle on, and `document.hidden` true
- **WHEN** `run_finished` (completed, $0.42) arrives
- **THEN** `document.title` is "✓ Done — Ralph GUI" and one Notification was constructed containing "completed" and "$0.42"

#### Scenario: No notification when off
- **GIVEN** the toggle off
- **WHEN** `run_finished` arrives with the tab hidden
- **THEN** no Notification was constructed and the title still changed

### Requirement: Theme and shortcuts
The header MUST offer Light / Dark / System (default System), stored in `localStorage` and applied as `data-theme` on `<html>`. Ctrl/Cmd+Enter SHALL click Run on Implement and Create plan on Plan, and Esc SHALL close the open modal. Key presses inside an input, textarea, select or contenteditable SHALL be ignored. A "Shortcuts" link SHALL list them.

#### Scenario: Theme persists
- **WHEN** the user picks Dark and the app re-renders
- **THEN** `document.documentElement.dataset.theme` is "dark" and the choice is still selected

#### Scenario: Shortcut ignored while typing
- **GIVEN** focus in the Extra instruction textarea
- **WHEN** Ctrl+Enter is pressed
- **THEN** no run request is sent

### Requirement: Plan and archive previews
After a successful plan run, Plan MUST show a summary of the new change (the first lines of the proposal, the task count, the spec files), with "Open in editor" buttons that call `POST /api/open` and never open anything automatically. The Archive dialog SHALL list the dry-run merge lines (ADDED/MODIFIED/REMOVED) before "Archive" is clicked.

#### Scenario: Archive preview listed
- **GIVEN** a mocked archive preview returning "api: ADDED Pause and resume endpoints"
- **WHEN** the Archive dialog opens
- **THEN** that line is shown above the Archive button

### Requirement: Truncation and reconnect
When a diff or log response has `truncated: true`, the UI MUST show "Output truncated — download the full log" with a link to `fullUrl`. When a run or terminal EventSource errors, the client SHALL reconnect once from the last seen `seq`/`from`. If that also fails, it SHALL show "Connection lost" with a "Reconnect" button. Settings SHALL offer "Prune orphan worktrees" and "Prune old runs" buttons that show what was removed.

#### Scenario: One automatic retry
- **GIVEN** a run stream whose first EventSource errors after event seq 4
- **WHEN** the error fires
- **THEN** a second EventSource is created whose URL or `Last-Event-ID` resumes after seq 4, and no "Connection lost" is shown

#### Scenario: Give up after one retry
- **WHEN** the second EventSource also errors
- **THEN** "Connection lost" and a "Reconnect" button are shown
