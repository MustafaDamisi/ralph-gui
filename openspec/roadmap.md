# Roadmap: ralph-gui-improvement-notes.md

The planned OpenSpec changes from `ralph-gui-improvement-notes.md` (2026-12-02), in the owner's priority order. Implement and archive them **one at a time, in this order**: several later changes build on code and spec text from earlier ones, and the notes say not to start new big features before the first three are done.

Before starting: finish `improve-parallel-scheduling` (its manual task 7.1), then archive it.

| # | Change | Notes section | Needs (archived first) | What it does |
|---|---|---|---|---|
| 1 | `token-quick-wins` | 6.2 (with 10.1) | — | Claude stops running the full validator suite, fail-fast validators, terse prompts, `maxAttemptsPerTask` 5 → 3, 15k focused reviewer diff |
| 2 | `pause-resume` | 1 | — | Persistent run state, graceful pause + "Pause now", resume with the same id/budget/attempts, crash → interrupted, never auto-resume |
| 3 | `ai-commit` | 5 (with 10.1) | token-quick-wins | Commit with AI on Overview (preview → edit → commit with hooks), read-only permission mode for reviewer/commit runs |
| 4 | `multi-language` | 7 | token-quick-wins | Detect Node/Python/Go/Rust/PHP/Java; validators, default tools and worktree linking per language |
| 5 | `history-cost` | 2 | pause-resume | Token capture, per-task breakdown, server-side filters/sort/pagination, stats, CSV/JSON export, delete run |
| 6 | `workflow-ux` | 3 | — | Edit/add/delete/reorder tasks, View prompt + Extra instruction, finish notifications, theme + shortcuts, plan/archive previews |
| 7 | `testing-reliability` | 4 | pause-resume, history-cost | Playwright E2E with the fake Claude, CI + coverage, validator timeout, health, pruning, body limits, truncation, SSE reconnect |
| 8 | `github-readiness` | 8 | testing-reliability | LICENSE, CHANGELOG, CONTRIBUTING, README first screen, screenshots, badges after the first green CI |
| 9 | `npm-publish` | 9 | testing-reliability, github-readiness | Package metadata, `--version`, `RALPH_GUI_PORT`, pack checks, tag-triggered publish workflow |
| 10 | `model-preferences` | 10 (+ 6.3 #8) | ai-commit | Per-role model preferences, one `resolveModel`, Auto routing with the user's own tiers, per-role pickers |
| 11 | `token-context-pruning` | 6.3 #7/#9/#10, 6.4 | history-cost, multi-language, model-preferences | Relevant specs only, stop on repeated failure, `reviewerWhen`, inline small files, opt-in scoped shell, caching investigation, shared parallel digest |

## Decisions taken from the notes
- **Section 10.1 overrides 5.4 and 6.2/6.3 where they conflict:** no hardcoded model anywhere. "Reviewer defaults to Haiku" was dropped; the AI Commit model is picker → `commitModel` → Claude Code default; Auto routing uses the user's own cheap/balanced/strong models.
- **`--verbose` stays:** Claude Code requires it with `--output-format stream-json` in `-p` mode.
- **"Check models" (10.4.6) is skipped:** `claude --model <id> --version` doesn't validate the model. A wrong id fails the run with a message naming the model and its source instead.
- **Pause:** graceful by default (finish the attempt in flight); "Pause now" kills it without counting it. Parallel worktrees are recreated on resume, not re-attached.

## Owner decisions still open
- **GitHub repo visibility.** The repo is private today. `github-readiness` (logged-out page check) and `npm-publish` (provenance) assume public. Decide before change 8.
- **npm package name.** `npm view ralph-gui` before change 9; switch to `@mustafadamisi/ralph-gui` if taken.
- **`NPM_TOKEN`.** Only the owner can create it.
