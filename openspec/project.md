# Project Context

**Ralph GUI**: a local web app for running the OpenSpec + Ralph workflow (Plan → Implement → Validate) against any repository, using the Claude Code CLI as the engine. You can run each task once (single pass) or keep retrying until the validators pass (loop).

## Why it exists
`ralphy-spec` scaffolds files but leaves gaps: `/ralphy-plan` writes `tasks.md` while its loop reads tasks only from `project.yml`, and headless Claude gets no permissions, so it stalls. Ralph GUI makes `tasks.md` the single source of truth and passes explicit tool permissions on every run.

## Stack
- Language: TypeScript (strict), Node.js ≥ 20
- Server: Hono on `@hono/node-server`, bound to `127.0.0.1` only. Live updates via Server-Sent Events (SSE).
- UI: React + Vite (in `web/`), served by the same server in production.
- Engine: Claude Code CLI run headless: `claude -p --output-format stream-json --verbose --permission-mode acceptEdits --allowedTools …`.
- Package manager: npm
- Tests: Vitest (server + core in Node; UI with jsdom + @testing-library/react).

## Architecture
- `src/core/`: pure logic with no HTTP: workspace detection, `tasks.md` parsing/writing, validator detection, prompt building, the runner state machine.
  - `git.ts` (the only module that runs git, always via `execFile`), `isolation.ts` + `review.ts` (run branches, review sessions)
  - `history.ts` (run summaries and costs from `.ralph/runs`), `overview.ts`, `spec-index.ts`, `archive.ts` (spec delta merge), `recent.ts` (`~/.ralph-gui/recent.json`)
- `src/core/claude.ts`: the only module that spawns `claude`. It takes an injectable `spawn` so tests use a fake process.
- `src/server/`: Hono routes + SSE, which call into `core`.
- `web/`: React UI with a sidebar of eight screens: Overview, Plan, Implement, Review, Validate, History, Specs, Settings. The workspace root can be switched at runtime (`POST /api/workspace/open`).
- `bin/ralph-gui.ts`: CLI entry, `npx ralph-gui [repoPath]` starts the server and opens the browser.
- Per-target-repo config: `<repo>/.ralph/config.json`. Run logs: `<repo>/.ralph/runs/<runId>.jsonl`.

## Conventions
- No `any`. ESLint (typescript-eslint recommended).
- Every requirement scenario maps to at least one Vitest test.
- Tests never spawn the real `claude` binary and never touch the network.
- Scripts: `npm run typecheck`, `npm test`, `npm run lint`, `npm run build`, `npm run dev`.
