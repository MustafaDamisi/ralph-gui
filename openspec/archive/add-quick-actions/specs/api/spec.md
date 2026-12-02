# api (delta for add-quick-actions)

## ADDED Requirements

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
