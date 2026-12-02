# ui Specification

## Purpose
The browser UI: app shell plus the Plan, Implement and Validate screens.

_Introduced by change `build-ralph-gui` (archived 2026-12-02)._

## Requirements

### Requirement: App shell
The UI MUST show the workspace root path, a change selector, and three tabs labelled "Plan", "Implement" and "Validate". When the workspace has no OpenSpec folder, it SHALL show an "Initialize OpenSpec" button instead of the tabs.

#### Scenario: Tabs shown
- **GIVEN** a mocked API returning a workspace with `hasOpenSpec: true`
- **WHEN** the app renders
- **THEN** tabs named "Plan", "Implement" and "Validate" are present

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
