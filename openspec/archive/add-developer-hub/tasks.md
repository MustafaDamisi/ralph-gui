# Tasks: add-developer-hub

Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Tests never spawn the real `claude` and never use the network. Git tests use real git in temp repos via `tests/core/git-helpers.ts` (isolated config, `describe.skipIf(!gitAvailable)`). Tests that touch the recent list set `RALPH_GUI_HOME` to a temp folder.

## 1. Switchable workspace
- [x] 1.1 Recent repositories store
  - **Implementation:** in `src/core/recent.ts`, `ralphHome()` (`$RALPH_GUI_HOME` or `~/.ralph-gui`), `recordRecent(root, now = new Date())` and `readRecent()`, as in the workspace spec. Write a temp file and rename it, then dedupe by `path.resolve` (lower-cased on win32) and cap at 10.
  - **Test plan:** `tests/core/recent.test.ts` covers *Most recent first, no duplicates*, *Capped at 10* and *Missing folders and corrupt file*.
- [x] 1.2 Mutable root in the server
  - **Implementation:** in `src/server/app.ts`, replace `const root` with `let currentRoot` and a `root()` accessor used by every route and by `reviewCtx` (computed per request). `createApp` records the initial root in the recent list unless `options.recordRecent === false`. Add `GET /api/recent` and `POST /api/workspace/open` (400 when the path isn't a directory, 409 while a run is active). Runs keep their own root (they already capture it at construction).
  - **Test plan:** `tests/server/hub-api.test.ts` covers *Switch repos*, *Bad path* and *Busy*. All existing server tests stay green, and a check confirms SSE events of a run started before a switch are still readable after it.

## 2. History
- [x] 2.1 Run summaries, totals and replay
  - **Implementation:** in `src/core/history.ts`, `readHistory(root, { activeRunId?, now? })` returns `{ runs, totals }` and `readRunLog(root, id)` returns the events. Read each `.jsonl` line by line with `JSON.parse` in a try block; ids must match `/^[A-Za-z0-9._-]+$/`. Local-date totals use `getFullYear/getMonth/getDate` of `now`.
  - **Test plan:** `tests/core/history.test.ts` covers *Summary of a finished run*, *Incomplete and corrupt logs*, *Totals by age* (fixtures dated relative to an injected `now`), *Replay* and *Unsafe id*.

## 3. Overview
- [x] 3.1 Git read helpers
  - **Implementation:** add `upstream()` (`rev-parse --abbrev-ref --symbolic-full-name @{u}`, undefined on failure), `aheadBehind(upstream)` (`rev-list --left-right --count <upstream>...HEAD`) and `lastCommits(n)` (`log -n --format=%H%x1f%s%x1f%an%x1f%aI`, split on `\x1f`) to `src/core/git.ts`.
  - **Test plan:** extend `tests/core/git.test.ts` for each helper on a temp repo, including a local `refs/remotes/origin/main` with `branch --set-upstream-to`.
- [x] 3.2 `buildOverview(root, { activeRunId?, gitRunner? })` in `src/core/overview.ts`
  - **Implementation:** combine the git helpers, `dirtyPaths()`, `listChanges` with `parseTasks` counts, the pending review (reuse the logic now in `app.ts` `reviewState`; move it to `src/core/review.ts` as `findPendingReview(root, gitRunner)`), and `readHistory(...).runs.slice(0, 5)`.
  - **Test plan:** `tests/core/overview.test.ts` covers *Git repo overview*, *Ahead and behind from local refs* and *Not a git repo*.

## 4. Settings
- [x] 4.1 `writeConfig` and `configWarnings`
  - **Implementation:** in `src/core/config.ts`, export `CONFIG_KEYS`; `writeConfig` rejects unknown keys and calls `mergeConfig(values, [])` (which throws on bad values) before writing via a temp file and rename. Keep `permissionMode` as an unknown key, so it's rejected with a message mentioning it.
  - **Test plan:** extend `tests/core/config.test.ts` with *Valid values written*, *Invalid values rejected, file unchanged* and *Unrestricted shell warning*.

## 5. Specs browser
- [x] 5.1 Spec index in `src/core/spec-index.ts`
  - **Implementation:** a line-based parser of `### Requirement:` / `#### Scenario:` headings plus the first non-empty line after `## Purpose`. Exports `listSpecs(root)` and `readSpec(root, domain)`; the domain must be a single safe folder name.
  - **Test plan:** `tests/core/spec-index.test.ts` covers *Index of a spec*, *No specs folder* and *Unsafe domain*, plus a check that the real `openspec/specs` of this repo indexes without errors (≥ 7 domains).

## 6. Archive
- [x] 6.1 Spec delta merge in `src/core/archive.ts`
  - **Implementation:** port the merge used for the manual archives into TypeScript as a pure function `computeSpecMerge(currentSpecs: Map<domain, text|undefined>, deltas: Map<domain, text>, { change, date })`. It returns `{ files: Map<domain, newText>, log: string[] }` or throws an `ArchiveError` naming the domain and requirement. Unbold MODIFIED blocks except the GIVEN/WHEN/THEN/AND keywords (the bug found in the manual archive).
  - **Test plan:** `tests/core/archive.test.ts` covers *Added, modified and removed*, *New domain* and the merge half of *Missing target aborts everything*. A regression test re-merges `openspec/archive/add-review-and-undo` onto the specs as they were before it (from `git show a542934:openspec/specs/...`) and asserts the requirement names match today's `openspec/specs/` for api, runner, ui and workspace.
- [x] 6.2 Archive run
  - **Implementation:** add `'archive'` to `RunKind` and an `ArchiveRun extends BaseRun` in `src/core/runs.ts`. The steps follow the archive spec: open-task check, then destination check, then validators, then `computeSpecMerge`, then write all spec files, then annotate allowed open tasks, then `rename` the change folder. If writing fails partway, restore the spec files from the in-memory originals before reporting the error.
  - **Test plan:** in `tests/core/archive.test.ts`, cover *Archive a finished change* (git temp repo), *Open tasks block archive*, *Allowed open task is recorded*, *Failing validators block archive* and the run half of *Missing target aborts everything*.

## 7. Server endpoints
- [x] 7.1 Hub read, config and archive endpoints
  - **Implementation:** `GET /api/overview`, `/api/history`, `/api/runs/:id/log` (served from the log file; the in-memory run is not needed), `/api/specs` and `/api/specs/:domain`; `GET`/`PUT /api/config`; `POST /api/changes/:name/archive`. Error mapping: `ConfigError` and `ArchiveError` → 400, not found → 404, busy → 409. The `/api/workspace` field `pendingReview` uses `findPendingReview`.
  - **Test plan:** `tests/server/hub-api.test.ts` covers *History after a run*, *Log of a past run after restart*, *Unknown spec domain*, *Save settings*, *Bypass refused* (api), *Archive through the API* and *Unknown change*.

## 8. UI
- [x] 8.1 Sidebar navigation and repo switcher
  - **Implementation:** `App.tsx` gets a vertical sidebar tablist with the 8 tabs (Overview by default). The header root becomes a button that opens `RepoSwitcher.tsx` (recent list, "Folder path" field, "Open" button, inline errors). After a switch: reload the workspace, select the first change, show Overview, and reset per-screen state by keying screens on `workspace.root`. Add the new API client methods to `web/src/api.ts`.
  - **Test plan:** update *Tabs shown* in `tests/ui/app.test.tsx`; `tests/ui/hub.test.tsx` covers *Open a recent repo* and *Error shown*.
- [x] 8.2 Overview and History screens
  - **Implementation:** `OverviewScreen.tsx` and `HistoryScreen.tsx`. History replays the events through `reduceRunEvent` into `LogPanel`. Overview's change button calls back into App to select the change and switch to Implement.
  - **Test plan:** `tests/ui/hub.test.tsx` covers *Overview content* and *Replay a run*.
- [x] 8.3 Settings and Specs screens
  - **Implementation:** `SettingsScreen.tsx` (form state is derived from `values` + `defaults`; Save sends the fields that differ from the defaults, built in a fixed key order; Reset sends `{}`), and `SpecsScreen.tsx` (read-only, with a "Show markdown" toggle rendering a `<pre>`). After saving settings, App reloads the workspace (config drives Implement hints and Validate rows).
  - **Test plan:** `tests/ui/hub.test.tsx` covers *Save only changed fields*, *Warning and error shown* and *Browse a domain*.
- [x] 8.4 Archive action
  - **Implementation:** `ArchiveDialog.tsx` (an inline panel, not `window.confirm`) used from Implement and Overview: the open-task allow checkboxes, an "Archive" button, and a run streamed via `useRun`; on `completed`, call App's refresh.
  - **Test plan:** `tests/ui/hub.test.tsx` covers *Archive with an allowed open task*.

## 9. Docs and final check
- [x] 9.1 README, project.md and full gate
  - **Implementation:**
    - README: sections for the hub screens, the repo switcher (`~/.ralph-gui/recent.json`, `RALPH_GUI_HOME`), History/costs, Settings rules and in-app Archive.
    - `openspec/project.md`: the 8-screen UI and the new core modules.
  - **Test plan:** `npm run typecheck && npm test && npm run lint && npm run build` all exit 0, and every scenario in this change's specs maps to a passing test (check each scenario name against the test files, as in `/ralphy-validate`).

## 10. Manual end-to-end (non-gating)
- [ ] 10.1 Use the hub for a day's work
  - **Implementation:** `ralph-gui` with no argument in one repo; switch to a second repo through the switcher; change the budget in Settings; run a task; check History and Overview; archive a finished change from the UI and compare `openspec/specs/` with what `/ralphy-archive` would produce.
  - **Test plan:** checklist: switching never needs a restart; costs in History match the run's `run_finished`; Settings refuses `bypassPermissions`; the archive leaves a clean, reviewable diff in `git diff`. Also covers the still-open dogfood checks from `build-ralph-gui` 10.1 and `add-review-and-undo` 9.1. Record findings here.
  - **Status at archive (2026-12-02):** not done (allowed at archive).
