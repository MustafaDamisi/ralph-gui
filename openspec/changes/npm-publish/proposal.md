# Proposal: npm-publish

Source: `ralph-gui-improvement-notes.md` Section 9 (roadmap priority 8). See `openspec/roadmap.md`. Only after `testing-reliability` and `github-readiness` are green: no publish before LICENSE and CI exist.

## Why
Using Ralph GUI today means cloning, building and running `node dist/bin/ralph-gui.js`. The goal is `npx ralph-gui <repo>` (and `npm install -g ralph-gui`) on any machine with Node 20+ and Claude Code, published automatically from a version tag and impossible to publish from a broken build.

## What
1. **Package metadata:** `description`, `repository`, `homepage`, `bugs`, `author`, `keywords`, and `prepublishOnly` = typecheck + test + lint + build. Keep `bin`, `files: ["dist"]`, `engines` and `type`. No `postinstall`, `prepublish` or `preferGlobal`.
2. **CLI:**
   - `--version`/`-v` prints the version from `package.json` and exits 0 before anything else; it wins over other arguments and never throws (prints "unknown" if the file can't be read).
   - The `RALPH_GUI_PORT` env var is a fallback for `--port`.
   - USAGE is updated.
3. **Pack check:**
   - CI runs `npm pack --dry-run` after the build and fails unless `dist/web/index.html` and `dist/bin/ralph-gui.js` are listed and nothing from `src/`, `web/src/`, `tests/` or `.ralph/` is.
   - A Vitest test runs the same check against `npm pack --dry-run --json`.
4. **`.github/workflows/publish.yml`:** triggered on `v*.*.*` tags. It checks that the tag matches the `package.json` version, runs the full gate and the pack dry-run, then `npm publish --provenance --access public` with `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}`. It's separate from CI.
5. **README:** an npx-first "Install and run" with a prerequisites block (Node 20+, Claude Code, Git), `--version` and `RALPH_GUI_PORT` in the options table, a short release flow (`npm version patch && git push --follow-tags`), and the Development section kept.

## Owner-only steps (Claude can't do these; documented in tasks)
- **`npm view ralph-gui`:** if the name is taken by someone else, switch to `@mustafadamisi/ralph-gui` everywhere. Record the output.
- **Create the `NPM_TOKEN`** (granular, read/write on this package only) and add it as a GitHub Actions secret. It never goes in any file.
- **The GitHub repo is currently private.**
  - npm `--provenance` requires a public repository on GitHub-hosted runners, and the README/repository links are only useful to others if it's public.
  - Decide public vs private before the first publish. If it stays private, drop `--provenance` (with a comment in the workflow) rather than blocking the publish.
- **The first publish:** run the local tarball install test (notes 9.6 step 2), then `npm publish`, then check `npx ralph-gui@latest --version` from a clean folder.

## Decisions (recorded so they aren't re-litigated)
No standalone binary (SEA/pkg/Bun), Docker, Homebrew/Scoop/winget, auto-update or install telemetry. A binary would still need Claude Code installed, and the optional native `node-pty` breaks in single-file binaries.

## Risks
- **Publishing a broken package.** Mitigation: `prepublishOnly`, the publish workflow's full gate, the pack checks and the local tarball test.
- **`prepublishOnly` recursing:** it runs `npm test` (Vitest), which never calls `npm publish`, so there's no recursion. A test asserts the script text.
- **The optional `node-pty` failing to install on some platforms.** It's already optional; the Terminal shows the install hint.
