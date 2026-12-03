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
