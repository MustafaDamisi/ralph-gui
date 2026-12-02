# ui (delta for add-review-and-undo)

## ADDED Requirements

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
