# Proposal: github-readiness

Source: `ralph-gui-improvement-notes.md` Section 8 (roadmap priority 7b, after `testing-reliability`). See `openspec/roadmap.md`.

## Why
- `package.json` says MIT, but there's no `LICENSE` file.
- There's no CHANGELOG or CONTRIBUTING.
- The README is 18k characters of text describing 9 tabs with no images.

A visitor can't tell in 30 seconds what Ralph GUI does or that it works.

## What
- **LICENSE:** standard MIT text, `Copyright (c) 2026 Mustafa Damisi` (the name given in the notes); a README "License" section; `package.json` stays `MIT`.
- **README top:** keep the one-line description, then the Implement screenshot, then a 5-line Quick start (`npm install`, `npm run build`, `node dist/bin/ralph-gui.js <path-to-repo>`) linking to the full install section. Badges (CI, License) go in **only after the first green CI run** from `testing-reliability`. No coverage, download or version badges until those numbers exist.
- **`CHANGELOG.md`:** a single `## 0.1.0` entry listing what exists today.
- **`CONTRIBUTING.md`:** dev mode, tests (`npm test`, `npm run test:e2e`), the OpenSpec change workflow, and "PRs need typecheck + test + lint green". No code of conduct in v1.
- **Screenshots:**
  - five PNGs in `docs/screenshots/` (overview, plan, implement, review, history), each under 500 KB, 1280×800, one theme, taken from the real app against a small demo repo;
  - `docs/screenshots/README.md` (at most 10 lines) on how to retake them;
  - the Implement screenshot embedded at the top, the others linked in a "Screenshots" section with captions.
- **Demo GIF/video:** optional. Linked rather than committed if over 5 MB.

## Decisions
- **The notes ask for CI grep checks only ("no Vitest tests").** This repo's rule is that every requirement scenario maps to a Vitest test, so `tests/repo/readiness.test.ts` checks the same things locally:
  - LICENSE exists, is MIT, and matches `package.json`;
  - the README has the License section, the Quick start and the Implement screenshot link;
  - the screenshot files exist and are each under 500 KB.

  CI runs it as part of `npm test`, so no separate grep steps are needed.
- **The screenshot test is skipped** (`it.skipIf`) until the files exist, so the code tasks can land before the manual screenshot task.

## Non-goals
No npm publish (that's `npm-publish`), no website, and no restyling the UI for screenshots.

## Risks
- **Screenshots going stale after UI changes.** Mitigation: the retake steps live in `docs/screenshots/README.md`.
- **The badge pointing at a failing workflow.** Mitigation: it's added only after a green run, which is recorded in `tasks.md`.
