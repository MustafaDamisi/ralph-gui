# ui (delta for add-built-in-terminal)

## MODIFIED Requirements

### Requirement: App shell
The UI MUST show a header with the workspace root path (as the repo switcher), a change selector and the isolation status, and a left sidebar navigation (`role="tablist"`, vertical) with the tabs "Overview", "Plan", "Implement", "Review", "Validate", "History", "Specs", "Settings" **and "Terminal"**, in that order. "Overview" SHALL be selected by default unless an active run is found on load (then its screen is selected). When the workspace has no OpenSpec folder, it SHALL show an "Initialize OpenSpec" button instead of the tabs.

#### Scenario: Tabs shown
- **GIVEN** a mocked API returning a workspace with `hasOpenSpec: true`
- **WHEN** the app renders
- **THEN** the tabs are exactly "Overview", "Plan", "Implement", "Review", "Validate", "History", "Specs", "Settings", **"Terminal"**, in order, and "Overview" is selected

#### Scenario: Init offered
- **GIVEN** a mocked workspace with `hasOpenSpec: false`
- **WHEN** the app renders
- **THEN** a button "Initialize OpenSpec" is present and the tabs are not

## ADDED Requirements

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
