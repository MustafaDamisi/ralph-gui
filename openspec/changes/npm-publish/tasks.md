# Tasks: npm-publish

Start after `testing-reliability` and `github-readiness` are archived. Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Owner-only steps are marked; Claude documents them and stops.

## 1. Owner decisions (do first)
- [ ] 1.1 Name check and repo visibility (owner)
  - **Implementation:** run `npm view ralph-gui` and record the output here. If the name belongs to someone else, use `@mustafadamisi/ralph-gui` in every later task. Decide whether the GitHub repo becomes public; if it stays private, task 3.1 drops `--provenance` with a comment.
  - **Files:** openspec/changes/npm-publish/tasks.md
  - **Test plan:** the `npm view` output and the visibility decision are written here.

## 2. CLI
- [ ] 2.1 `--version`/`-v` and `RALPH_GUI_PORT`
  - **Implementation:** `parseCliArgs` returns `{ kind: "version" }` when the flag is present (checked first); `readPackageVersion()` tries both relative paths through `import.meta.url` and returns "unknown" on failure; `main` prints and returns; env fallback for the port; USAGE updated.
  - **Files:** src/cli.ts, tests/server/cli.test.ts
  - **Test plan:** *Version wins*, *Unknown flag still errors* and *Env fallback and precedence*; existing CLI tests stay green.

## 3. Packaging
- [ ] 3.1 Metadata, workflow, and pack checks
  - **Implementation:** the `package.json` fields; `.github/workflows/publish.yml` (from notes 9.5, with the package name from 1.1); a CI step after the build that greps `npm pack --dry-run` output; `tests/repo/packaging.test.ts` (reads `package.json` and the workflow, and runs `npm pack --dry-run --json` only when `dist/web/index.html` exists, otherwise skipped with a reason).
  - **Files:** package.json, .github/workflows/publish.yml, .github/workflows/ci.yml, tests/repo/packaging.test.ts
  - **After:** 1.1
  - **Test plan:** *Metadata complete*, *Pack list* and *Workflow shape*.

## 4. Docs and final check
- [ ] 4.1 README install section and full gate
  - **Implementation:** the npx-first install section with prerequisites, the options table plus `--version` and `RALPH_GUI_PORT`, and the release flow; Development kept.
  - **Files:** README.md
  - **Test plan:** the full gate exits 0, and every scenario in this change maps to a passing test.

## 5. First publish (owner, non-gating)
- [ ] 5.1 Local tarball test, token, first publish
  - **Implementation:**
    - `npm run build && npm pack`, then install the `.tgz` globally in a temp folder; check `ralph-gui --version`, `ralph-gui --help`, and a run against a temp repo with `/api/health`; uninstall.
    - Owner: create a granular npm token and the `NPM_TOKEN` GitHub secret.
    - `npm publish --dry-run`, then push tag `v0.1.0` (or publish 0.1.0 by hand once, as the notes allow, and use tags afterwards).
    - From a clean folder: `npx ralph-gui@latest --version`.
  - **Files:** openspec/changes/npm-publish/tasks.md
  - **After:** 4.1
  - **Test plan:** each command's output is recorded here.
