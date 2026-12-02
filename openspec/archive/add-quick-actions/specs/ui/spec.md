# ui (delta for add-quick-actions)

## ADDED Requirements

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
