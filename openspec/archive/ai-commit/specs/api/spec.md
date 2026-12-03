# api (delta for ai-commit)

## ADDED Requirements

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
