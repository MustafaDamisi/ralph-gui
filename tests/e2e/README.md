# End-to-end tests

`npm run test:e2e` builds the UI, then Playwright starts `tests/e2e/server.ts`: the real app on a temporary git repo, served on `127.0.0.1:4399`, with a **scripted fake Claude** (never the real CLI, never the network). Chromium only, one worker.

- `happy-path.spec.ts`: Initialize → Plan → Implement → Review (accept) → Merge, checked in `git log`.
- `pause-resume.spec.ts`: Pause → Pause now → Resume from the banner.
- `history.spec.ts`: filter by status, run detail with the task breakdown, export link, empty filter result.
- `failure.spec.ts`: a validator that always fails → the task ends `blocked` and the run stops.

The server adds test-only POST routes (`/__e2e/repo`, `/__e2e/claude`, `/__e2e/commit`, `/__e2e/git`) for fresh repos, Claude's behaviour and git assertions; they exist only in this script. First run: `npx playwright install chromium`. Debug with `npm run test:e2e:ui`; traces of failed tests are kept in `test-results/`.
