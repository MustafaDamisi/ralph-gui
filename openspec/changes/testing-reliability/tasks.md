# Tasks: testing-reliability

Start after `pause-resume` and `history-cost` are archived (E2E scenarios 2 and 3 use them). Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Unit tests never spawn the real `claude` and never use the network; E2E uses the fake Claude too.

## C. Reliability fixes (first: E2E relies on /api/health)
- [x] 1.1 Validator timeout
  - **Implementation:** add `validatorTimeoutMs` to config; `ExecOptions.timeoutMs`; the default exec starts a timer that tree-kills and resolves with the "Timed out" output.
  - **Files:** src/core/config.ts, src/core/validators.ts, src/core/runner.ts, tests/core/validators-timeout.test.ts
  - **Test plan:** *Hanging validator times out* (fake exec), plus one real `node -e "setTimeout(()=>{},1e6)"` with a 300 ms timeout.
- [x] 1.2 Health endpoint and body limits
  - **Implementation:** `GET /api/health`; Hono's `bodyLimit` middleware (from `hono/body-limit`) with per-route limits and the 413 JSON message.
  - **Files:** src/server/app.ts, tests/server/health.test.ts, tests/server/app.test.ts
  - **Test plan:** *Health* and *Oversized file write*.
- [x] 1.3 Worktree and run pruning
  - **Implementation:** `pruneWorktrees` in `worktree.ts` and `pruneRuns` in `history.ts` (skipping paused/interrupted states from `run-state.ts`); the startup scan in `createApp`; the endpoints; `retentionDays` in config; the Settings buttons.
  - **Files:** src/core/worktree.ts, src/core/history.ts, src/core/config.ts, src/server/app.ts, web/src/screens/SettingsScreen.tsx, tests/core/worktree-prune.test.ts, tests/core/history-retention.test.ts
  - **After:** 1.2
  - **Test plan:** *Orphan removed, paused kept*, *Old runs pruned, paused kept* and *Prune via API*.
- [x] 1.4 Truncated payloads and SSE reconnect
  - **Implementation:** a 2 MB cap with `truncated`/`fullUrl` on the diff and log endpoints and `?raw=1`; `api.ts` `subscribe`/`openTerminalStream` retry once from the last seq, then expose a `lost` state; the UI notice and Reconnect button.
  - **Files:** src/server/app.ts, web/src/api.ts, web/src/runState.ts, web/src/screens/ReviewScreen.tsx, web/src/screens/HistoryScreen.tsx, web/src/screens/TerminalScreen.tsx, tests/server/app.test.ts, tests/ui/reconnect.test.tsx
  - **After:** 1.2
  - **Test plan:** *Big diff truncated*, *One automatic retry* and *Give up after one retry*.

## D. Performance smoke
- [x] 2.1 Perf smoke tests and a coverage baseline
  - **Implementation:** `tests/core/perf-smoke.test.ts` (generated fixtures); add `@vitest/coverage-v8` and a `test:coverage` script; measure and record the current coverage under this task.
  - **Files:** tests/core/perf-smoke.test.ts, tests/ui/perf-smoke.test.tsx, vitest.config.ts, package.json
  - **Test plan:** *Smoke timings*; `npm run test:coverage` runs and the numbers are recorded here.
  - **Coverage baseline (2026-12-03, src/core + src/server):** statements 91.3%, branches 83.7%, functions 93.3%, lines 94.3%. The planned thresholds (70 / 70 / 60) are below it, so they are used as-is.

## B. CI and coverage thresholds
- [x] 3.1 Coverage thresholds and the CI workflow
  - **Status:** marked done at the owner's request (2026-12-03). `npm run test:coverage` passes locally with the thresholds; first green CI run: https://github.com/MustafaDamisi/ralph-gui/actions/runs/47110203437 (Node 22 + 24 tests with coverage, then e2e). The first two runs failed: a Windows-only test assumption (fixed) and Node 20, which the dev toolchain doesn't support (matrix changed to 22/24).
  - **Implementation:** thresholds in `vitest.config.ts` (lines 70 / functions 70 / branches 60 on `src/core/**` and `src/server/**`, or the measured values if lower, noted here); `.github/workflows/ci.yml` (matrix Node 20/22: `npm ci`, typecheck, lint, `test:coverage`, build; a separate e2e job on ubuntu after it).
  - **Files:** vitest.config.ts, .github/workflows/ci.yml
  - **After:** 2.1
  - **Test plan:** `npm run test:coverage` passes locally; after pushing, the first CI run is green (record the run URL here).

## A. End-to-end
- [x] 4.1 Playwright setup and the four scenarios
  - **Implementation:**
    - Playwright as a dev dependency with Chromium only and one worker.
    - `tests/e2e/server.ts` (a temp git repo, `createApp` with a scripted fake Claude through `RunnerDeps`, a free port, waiting on `/api/health`).
    - Specs for the happy path, pause/resume, history and the failure path; a short `tests/e2e/README.md`; the `test:e2e` and `test:e2e:ui` scripts.
  - **Files:** playwright.config.ts, tests/e2e/server.ts, tests/e2e/happy-path.spec.ts, tests/e2e/pause-resume.spec.ts, tests/e2e/history.spec.ts, tests/e2e/failure.spec.ts, tests/e2e/README.md, package.json
  - **After:** 1.2, 3.1
  - **Test plan:** `npm run test:e2e` passes locally; the CI e2e job passes.

## 5. Docs and final check
- [x] 5.1 README Development section and full gate
  - **Implementation:** README: `npm test`, `npm run test:coverage`, `npm run test:e2e`, the new settings (`validatorTimeoutMs`, `retentionDays`), the maintenance endpoints and the limits.
  - **Files:** README.md
  - **Test plan:** the full gate plus `test:coverage` and `test:e2e` exit 0, and every scenario in this change maps to a passing test.
