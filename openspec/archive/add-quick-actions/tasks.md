# Tasks: add-quick-actions

Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Tests never spawn the real `claude`, never launch real apps, and never use the network. Git tests use real git in temp repos (`tests/core/git-helpers.ts`, isolated config).

## 1. Git setup
- [x] 1.1 `src/core/git-setup.ts`
  - **Implementation:** `initRepository`, `previewInitialCommit` and `makeInitialCommit`, all through `createGit` (add the small helpers needed: `init`, `configGet`/`configSet`, and a dry-run stage list via `git add -A --dry-run -- . ":(exclude).ralph"`, which neither stages nor writes). Append to `.gitignore` while keeping its line ending style. Suspicious-name patterns live in one exported constant.
  - **Test plan:** `tests/core/git-setup.test.ts` covers *Plain folder*, *Existing .gitignore kept*, *Already set up*, *Preview flags secrets*, *Commit with a new identity*, *Suspicious files need confirmation* and *Missing identity refused*.

## 2. Launchers and editor setting
- [x] 2.1 `src/core/launch.ts` and the `editor` config key
  - **Implementation:** a pure `launchCommand` (table from the launch spec) plus `defaultLauncher(cmd, cwd)` = `spawn(command, args, { cwd, detached: true, stdio: 'ignore', windowsHide: false, shell })`, then `unref()`. Detect Windows Terminal with `where wt.exe` once and cache it. Add `editor` to `RalphConfig`/`CONFIG_KEYS`/`mergeConfig`.
  - **Test plan:** `tests/core/launch.test.ts` covers *Windows terminal choice*, *Editor and folder* and *Unsafe editor refused*; `tests/core/config.test.ts` covers *Bad editor in config*.

## 3. Per-run model
- [x] 3.1 `model` on runs, events and history
  - **Implementation:** add `model?` to `RunnerOptions`, `PlanRunOptions` and the retry plan; compute the effective model (`options.model ?? config.model`) and pass it to `buildClaudeArgs`/`buildPlanArgs`. Add `model?` to `run_started` and `RunSummary`. Export `isValidModelId`.
  - **Test plan:** `tests/core/runner.test.ts` covers *Override for one run*; `tests/core/claude.test.ts` covers *Plan run uses the override*; `tests/core/history.test.ts` covers *History shows the model*.

## 4. Server
- [x] 4.1 Git setup, open and model endpoints
  - **Implementation:** the endpoints from the api delta. `createApp` gets an injectable `launcher` option (default `defaultLauncher`). `model` is validated with `isValidModelId` on the three run-starting endpoints and passed through.
  - **Test plan:** `tests/server/quick-actions.test.ts` covers *Init, preview, commit*, *Init twice*, *Open editor*, *Unknown target* and *Invalid model*.

## 5. UI
- [x] 5.1 Git setup card on Overview
  - **Implementation:** `GitSetupCard.tsx` with the API client methods `gitInit`, `gitPreview` and `gitInitialCommit`.
  - **Test plan:** `tests/ui/quick-actions.test.tsx` covers *Secrets must be confirmed*.
- [x] 5.2 Model picker
  - **Implementation:** a `ModelPicker.tsx` that stores to `localStorage` under the key `ralph.model.<root>`, used in Plan, Implement and the Review retry form. The API client gets an optional `model` on `startPlan`, `startRun` and `retryTask`. Add a Model column to History.
  - **Test plan:** `tests/ui/quick-actions.test.tsx` covers *Haiku for a run*, plus a check that "Default" sends no `model` key.
- [x] 5.3 Open in… menu
  - **Implementation:** an `OpenInMenu.tsx` in the header.
  - **Test plan:** `tests/ui/quick-actions.test.tsx` covers *Open terminal*.

## 6. Docs and final check
- [x] 6.1 README and full gate
  - **Implementation:** README: "Starting from scratch" (git setup), the model picker, Open in…, and the `editor` key in the config table.
  - **Test plan:** `npm run typecheck && npm test && npm run lint && npm run build` all exit 0, and every scenario in this change maps to a passing test.

## 7. Manual (non-gating)
- [ ] 7.1 Try it on a fresh folder
  - **Implementation:** `ralph-gui C:\tmp\new-project` on a folder with a few files and a fake `.env`. Initialize git, check the preview, make the first commit, then run one task with "Haiku" and one with "Opus". Use each Open in… button.
  - **Test plan:** checklist: `.env` never committed; History shows both models; Windows Terminal (or cmd) opens in the repo folder; the editor opens the folder. Record findings here.
  - **Status at archive (2026-12-02):** not done (allowed at archive).
