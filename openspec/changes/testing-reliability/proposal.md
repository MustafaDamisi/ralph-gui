# Proposal: testing-reliability

Source: `ralph-gui-improvement-notes.md` Section 4 (roadmap priority 7a, before `github-readiness`). See `openspec/roadmap.md`.

## Why
Unit and UI tests are good, but nothing proves the whole app works in a real browser, nothing runs automatically on push (no `.github/`), and there's no coverage floor. Several failure modes can still hang or leak (all verified in the code):
- a hanging validator hangs the run (no timeout);
- a killed server orphans worktrees under `~/.ralph-gui/worktrees`;
- logs grow forever;
- request bodies have no size limit;
- big diffs and logs are sent in full;
- a dropped EventSource is never retried.

## What
- **A. End-to-end (Playwright, dev dependency only):**
  - `tests/e2e/server.ts` starts the real app (`createApp` + `serve`) on a temp git repo with the **fake Claude** injected; never the real `claude`, never the network.
  - Four scenarios: the happy path (init → plan → implement → review → merge), pause/resume, history (filter, detail, export), and the failure path (blocked).
  - `npm run test:e2e`; `npm test` stays Vitest-only.
- **B. CI and coverage:**
  - `.github/workflows/ci.yml`: Node 20 and 22, `npm ci`, typecheck, lint, test, build, then a separate e2e job on ubuntu.
  - `@vitest/coverage-v8` with thresholds lines 70 / functions 70 / branches 60 on `src/core` and `src/server` (`web/` excluded in v1, and said so).
  - `npm run test:coverage`; CI fails below the thresholds.
- **C. Reliability fixes, in the notes' order:**
  1. `validatorTimeoutMs` (default 600,000, one global value in v1): kills the process tree and fails with "Timed out after …ms".
  2. `GET /api/health` → `{ ok, version, claude: "ok" | "missing" }`.
  3. `pruneWorktrees(root)` plus `POST /api/worktrees/prune` and a Settings button. A startup scan removes only worktrees of runs that are neither live nor paused.
  4. `retentionDays` (default 90, 0 = keep forever) with a manual "Prune old runs" action; logs of paused/interrupted runs are never deleted.
  5. Body limits: 1 MB for config, 5 MB for change files, everything else 1 MB, with a clear 413.
  6. **Truncation flag** (chosen over pagination, as simpler for both endpoints): diff and log responses over 2 MB include `truncated: true` plus the full-download link; the UI shows "Output truncated — download the full log".
  7. **SSE reconnect:** one automatic retry from the last seen `seq`/`from`, then a "Connection lost — Reconnect" button.
- **D. Performance smoke tests:** `parseTasks` on 500 tasks, `summarize` on 10,000 events, and rendering Implement with 200 tasks, each under 1 s (generated in memory or in a temp dir).

## Non-goals
No load or multi-user testing, no real-Claude E2E, no telemetry, no change to the existing Vitest setup beyond adding coverage.

## Risks
- **E2E flakiness on Windows and CI.** Mitigation: wait on `/api/health`, use a per-test temp repo and port, keep Chromium only, and use one worker.
- **Coverage thresholds failing on day one.** Mitigation: measure first (task 2.1 records current coverage); set the thresholds at or below the measured values, never above the notes' numbers.
- **The startup prune deleting a paused run's worktree.** Mitigation: `pause-resume` deletes worktrees on pause anyway; the scan also skips any run id that has a `paused`/`interrupted` state file (a test covers it).

## Implementation notes
- **Bug found by the e2e tests:** with `.ralph/` in a repo's `.gitignore`, `git add -A -- . :(exclude).ralph` fails ("The following paths are ignored…"), so every task commit failed. `createGit` now leaves out of `git add` any exclude that git already ignores (`git check-ignore --no-index`, checked once per helper); `addAll()` is used by the initial commit too. Regression test: `tests/core/git-ignored-ralph.test.ts`.
- The validator timeout lives in `runValidators` (each validator gets its own abort signal; Stop and the timeout both abort it, and an exec that ignores the abort is given up on after 2 s), so it works for any exec, not only `defaultExec`.
- `/api/health` checks Claude through an injectable `claudeCheck` (default: `claude --version` once, cached), so tests never run the real CLI.
- The startup worktree scan is exposed as `app.state.startup`; it touches git only when there is something to remove.
- The run event stream accepts `?from=<seq>` (besides `Last-Event-ID`); the client retries once from the last seen event and otherwise reports `lost`. The terminal stream retries once too and writes a "Connection lost" line into the terminal.
- **CI matrix is Node 22 and 24, not 20 and 22:** the dev toolchain cannot run on Node 20 (Vitest 5 needs `^22.12.0`, jsdom 31 needs `^22.22.2`; on Node 20 every jsdom worker fails to start). `package.json` still says `engines.node >=20` for running the app; that is no longer verified in CI and should be decided in `npm-publish`.
- The first CI run also caught a Windows-only assumption in `tests/core/worktree.test.ts` (a POSIX symlink is not matched by a `node_modules/` gitignore pattern, so the explicit exclude is expected there); fixed.
- E2E: `tests/e2e/server.ts` (started by Playwright's webServer via tsx) adds test-only POST routes for fresh repos, Claude's behaviour, commits and git output (POST because the app's static catch-all answers every GET).
