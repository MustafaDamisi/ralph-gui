# Tasks: build-ralph-gui

Do these in order. Tick a box only when its test plan passes. Tests never spawn the real `claude` and never use the network.

## 1. Project setup
- [x] 1.1 Scaffold the TypeScript project
  - **Implementation:** `package.json` (`"type": "module"`, `bin: { "ralph-gui": "dist/bin/ralph-gui.js" }`), scripts `dev` (server via `tsx watch` + `vite` for `web/`), `build` (`tsc -p tsconfig.build.json && vite build web`), `typecheck`, `test` (`vitest run`), `lint` (`eslint .`). Deps: `hono`, `@hono/node-server`. Dev deps: `typescript`, `tsx`, `vitest`, `jsdom`, `vite`, `@vitejs/plugin-react`, `react`, `react-dom`, `@types/react`, `@types/react-dom`, `@types/node`, `@testing-library/react`, `@testing-library/user-event`, `eslint`, `@eslint/js`, `typescript-eslint`. Vitest: `environment: 'node'` by default, with `environmentMatchGlobs` mapping `tests/ui/**` to `jsdom`. `.gitignore`: `node_modules`, `dist`, `.ralph/runs`. Add `tests/smoke.test.ts`.
  - **Test plan:** `npm install`, then `npm run typecheck && npm test && npm run lint && npm run build` all exit 0.
  - **Note:** Vitest 5 removed `environmentMatchGlobs`, so `vitest.config.ts` uses two `projects` (node by default, `tests/ui/**` in jsdom) for the same split.

## 2. Workspace
- [x] 2.1 `openWorkspace` and `initOpenSpec` in `src/core/workspace.ts`
  - **Implementation:** use `fs/promises`. List `openspec/changes/*` folders that contain `tasks.md`, sorted. Init creates folders with `{ recursive: true }` and writes `project.md` only when it's missing (`flag: 'wx'`, ignore `EEXIST`).
  - **Test plan:** `tests/core/workspace.test.ts` with `fs.mkdtemp` dirs covers all scenarios of *Open a repository* and *Initialize OpenSpec*.
- [x] 2.2 Config and validator detection in `src/core/config.ts`
  - **Implementation:** a `RalphConfig` type plus `DEFAULT_CONFIG`; shallow-merge JSON; throw on `permissionMode === "bypassPermissions"`. `detectValidators(root)` reads `package.json` scripts in the order typecheck, test, lint, build.
  - **Test plan:** `tests/core/config.test.ts` covers *Repo config with safe defaults* and *Validator detection*.

## 3. tasks.md handling
- [x] 3.1 `parseTasks`, `setTaskDone`, `restoreCheckboxes` in `src/core/tasks-file.ts`
  - **Implementation:** split on `/\r?\n/` while keeping the original separators (detect `\r\n`). Task regex: `/^(\s*)- \[( |x|X)\] (\d+(?:\.\d+)*)\s+(.*)$/`. Body = following lines indented deeper than the task line until the next task or heading. `setTaskDone` rewrites a single character position.
  - **Test plan:** `tests/core/tasks-file.test.ts` covers all tasks-file scenarios, including a CRLF fixture and a round trip (`setTaskDone` then parse).

## 4. Claude process + parsing
- [x] 4.1 `buildClaudeArgs`, stream parser and `runClaude` in `src/core/claude.ts`
  - **Implementation:** `runClaude({ args, cwd, spawn, onEvent }) → Promise<{ exitCode, costUsd, isError }>`. Read stdout with `readline`. The default `spawn` is `child_process.spawn('claude', args, { cwd, shell: process.platform === 'win32' })`; on Windows, check whether `claude` resolves to `claude.cmd` and quote arguments safely. `killCommand(pid, platform)` returns `taskkill` args on win32 and otherwise `process.kill(-pid)`. Add a `tests/fakes/fake-claude.ts` helper that returns an EventEmitter-based fake child with a scripted stdout.
  - **Test plan:** `tests/core/claude.test.ts` covers *Claude invocation* (exact args, never bypass) and *Stream parsing* (cost captured, garbage line), plus *Windows kill command*.

## 5. Prompts
- [x] 5.1 Prompt builders in `src/core/prompts.ts`
  - **Implementation:** `buildImplementPrompt({ change, task, specPaths, validators, previousFailure? })` truncates failure output to its last 4000 chars. `buildPlanPrompt({ idea, projectMd? })` embeds the plan procedure (adapted from `.claude/commands/ralphy-plan.md` and stored as a string constant in `src/core/templates/plan.ts`) and states that `tasks.md` items must use the `- [ ] N.N Title` format.
  - **Test plan:** `tests/core/prompts.test.ts` covers *Prompt contents* (first attempt and retry).

## 6. Runner
- [x] 6.1 Validator execution in `src/core/validators.ts`
  - **Implementation:** `runValidators(validators, { cwd, exec })` runs them in sequence, capturing combined output, and returns `[{ id, passed, output, durationMs }]`. `exec` can be injected.
  - **Test plan:** unit test with an injected exec: pass/fail captured, order kept.
- [x] 6.2 Runner state machine in `src/core/runner.ts`
  - **Implementation:** `createRunner({ root, config, change, taskIds, mode, deps: { spawnClaude, exec, now, kill } })` returns `{ id, start(), stop(), subscribe(fn) }`. Per attempt: read tasks.md (before) → run Claude → read tasks.md (after) → write `restoreCheckboxes(before, after)` → validators → decide. Budget check before each attempt. Append every event to `.ralph/runs/<id>.jsonl`. Optional git checkpoint through the injected `exec`.
  - **Test plan:** `tests/core/runner.test.ts` covers every scenario in *Single-pass mode*, *Loop mode*, *Budget and stop*, *Run log* and *Optional checkpoint commits*, using fake Claude and fake validators in a temp repo.

## 7. Server
- [x] 7.1 Hono app in `src/server/app.ts` (+ `src/server/sse.ts`)
  - **Implementation:** `createApp({ root, deps })` so tests can call `app.request(...)` without opening a port. Host-header guard middleware. Path-traversal guard: `path.resolve(changeDir, p)` must start with `changeDir + path.sep`. Track a single active run → 409. Plan run: snapshot the change list before and after, emit `newChanges`. Validate run: validators only, emitting `validator_result`. SSE replays past events for late subscribers, then streams live ones.
  - **Test plan:** `tests/server/app.test.ts` covers every scenario in the api spec (foreign host, read change, traversal, invalid mode, 409, events streamed, plan has no shell, new change reported).
- [x] 7.2 CLI entry `bin/ralph-gui.ts`
  - **Implementation:** parse `[repoPath]` (default `process.cwd()`) and `--port`; serve `dist/web` statically plus the API on `127.0.0.1`; print the URL; open the browser (`start` on win32, `open` on darwin, `xdg-open` elsewhere) unless `--no-open`. Fail with a clear message if `claude --version` can't be run.
  - **Test plan:** unit test of the arg parser (`["../x","--port","5000"]` → `{ root: resolved, port: 5000, open: true }`). Manual check: `npm run build && node dist/bin/ralph-gui.js ../Ralphy --no-open` prints the URL.

## 8. UI
- [x] 8.1 App shell, API client and workspace init in `web/src/`
  - **Implementation:** `api.ts` wraps fetch and EventSource (both injectable for tests). `App.tsx`: header with the root path + change `<select>`; tabs; the "Initialize OpenSpec" state. Plain CSS with tokens (no UI framework): calm neutral palette, one accent, a monospace output panel.
  - **Test plan:** `tests/ui/app.test.tsx` covers *App shell* (tabs shown, init offered).
- [x] 8.2 Implement screen
  - **Implementation:** task list with a status pill per task, a mode radio group ("Single pass" / "Loop until green"), Run/Stop, live log panel (auto-scroll, capped at 5,000 lines), attempt counter, and cost total.
  - **Test plan:** `tests/ui/implement.test.tsx` covers *Implement screen with mode switch* and *Live output*.
- [x] 8.3 Plan and Validate screens
  - **Implementation:** Plan: textarea, Create plan, then editable file panels with Save (`PUT /api/changes/:name/files`). Validate: Run validators button plus result rows with expandable `<details>` output.
  - **Test plan:** `tests/ui/plan.test.tsx` and `tests/ui/validate.test.tsx` cover *Plan screen* and *Validate screen*.

## 9. Final validation
- [x] 9.1 Full check and README
  - **Implementation:** README covering install, `npx ralph-gui <repo>`, the single vs loop modes, `.ralph/config.json` options, and safety defaults.
  - **Test plan:** `npm run typecheck && npm test && npm run lint && npm run build` all exit 0, and every spec scenario maps to a passing test.

## 10. Manual end-to-end (non-gating)
- [ ] 10.1 Dogfood on the Ralphy repo
  - **Implementation:** `node dist/bin/ralph-gui.js ../Ralphy`, select `redesign-landing-high-end`, run task 2.1 in Single pass, then the rest in Loop mode with a $3 budget.
  - **Test plan:** checklist: live output appears; checkboxes tick only after validators pass; Stop kills Claude (no `claude` left in Task Manager); `.ralph/runs/*.jsonl` is written. Record findings here.
  - **Status at archive (2026-12-02):** not run yet (non-gating). Carried over to the dogfood task of the next change.
