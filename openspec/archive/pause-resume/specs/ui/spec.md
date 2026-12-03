# ui (delta for pause-resume)

## ADDED Requirements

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
