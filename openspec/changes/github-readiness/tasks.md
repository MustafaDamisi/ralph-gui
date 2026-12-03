# Tasks: github-readiness

Start after `testing-reliability` is archived (CI must exist). Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green.

## 1. Files
- [ ] 1.1 LICENSE, CHANGELOG, CONTRIBUTING and the readiness test
  - **Implementation:**
    - `LICENSE` (standard MIT, copyright line from the spec).
    - `CHANGELOG.md` with `## 0.1.0`, listing Plan/Implement/Validate, Review and undo, Developer hub, quick actions, reviewer agent, terminal, parallel agents and scheduling, plus whatever later changes have landed by then.
    - `CONTRIBUTING.md`.
    - `tests/repo/readiness.test.ts`, with the screenshot test skipped while the files are missing.
    - `vitest.config.ts` includes `tests/repo/**` in the node project.
  - **Files:** LICENSE, CHANGELOG.md, CONTRIBUTING.md, tests/repo/readiness.test.ts, vitest.config.ts
  - **Test plan:** *License consistent* and *Files present* pass.
- [ ] 1.2 README first screen and License section
  - **Implementation:** restructure the top (description, Implement screenshot, Quick start ≤ 5 lines, link to the install section), add "## License" at the end and a "Screenshots" section linking all five with one-line captions. No badges yet.
  - **Files:** README.md, tests/repo/readiness.test.ts
  - **After:** 1.1
  - **Test plan:** *Top of README* passes (the image link may point to a file added in 2.1).

## 2. Screenshots (manual)
- [ ] 2.1 Take the five screenshots
  - **Implementation:** follow `docs/screenshots/README.md`: `npm run dev`, a temp repo with one small change, one small or fake task run so the screens have data, 1280×800, browser chrome cropped, one theme, compressed under 500 KB each.
  - **Files:** docs/screenshots/01-overview.png, docs/screenshots/02-plan.png, docs/screenshots/03-implement.png, docs/screenshots/04-review.png, docs/screenshots/05-history.png, docs/screenshots/README.md
  - **After:** 1.2
  - **Test plan:** *Screenshots present and small* now runs (no longer skipped) and passes.

## 3. Badges and final check
- [ ] 3.1 Badges after the first green CI run
  - **Implementation:** once CI is green on `main`, add the CI and License badges (exact markdown in the notes, 8.4) on one line at the top of the README; record the green run URL here.
  - **Files:** README.md, openspec/changes/github-readiness/tasks.md
  - **After:** 2.1
  - **Test plan:** the readiness test passes; the full gate exits 0.

## 4. Manual (non-gating)
- [ ] 4.1 Logged-out check of the GitHub page
  - **Implementation:** open the repo page in a private window (the repo is private today: either make it public first, or check while logged in and note that).
  - **Files:** openspec/changes/github-readiness/tasks.md
  - **Test plan:** checklist recorded here: the README top renders, the screenshot loads, the LICENSE link works, the badges show green.
