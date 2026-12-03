# ui (delta for workflow-ux)

## ADDED Requirements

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
