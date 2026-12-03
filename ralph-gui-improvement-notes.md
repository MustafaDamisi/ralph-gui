# Ralph GUI — Implementation Notes for Claude

Repo: `https://github.com/MustafaDamisi/ralph-gui`
Version reviewed: `0.1.0` — 2026-12-02
Scope of this file: **only the 10 items below**. Do not change anything else from the earlier review in this batch (Claude-only engine, API auth, GitHub PR integration, cloud version).

1. Pause, resume, and recovery
2. History and cost are too thin
3. UX gaps in the workflow itself
4. Testing and reliability
5. AI Commit button — commit uncommitted changes with a Claude-written description
6. Cheapest token usage with better results — cost problems in the codebase and how to fix them
7. Do Next — Non-Node / multi-language support (Python, Go, Rust, PHP, Java)
8. Do Next — GitHub readiness: LICENSE, CI, screenshots and demo
9. Publish to npm — install and run with `npx ralph-gui` without cloning the repo
10. Model selection — by user preference, never hardcoded

## Priority roadmap — work in this order, not in section-number order

This is the order the owner chose on 2026-12-02. Do not add new big features before the first three are done.

| Priority | What | Section in this file | Why first |
|---|---|---|---|
| 1 — Do first | Cheapest token usage, quick wins only (Section 6.2) | Section 6.2 | Biggest saving, least risk. Reviewer to Haiku, fail-fast validators, do not let Claude run the full suite, terse prompts, maxAttempts 5 → 3. |
| 2 — Do first | Pause, resume, and recovery | Section 1 | A long run you cannot pause is a run you will not trust. |
| 3 — Do first | AI Commit button | Section 5 | Small, cheap with Haiku, used every day. |
| 4 — Do next | Non-Node / multi-language support | Section 7 | README says "any repository" but today it only really works for npm projects. |
| 5 — Do next | History search and per-task cost | Section 2 | Proves whether the token fixes in Priority 1 actually worked. Do not duplicate it — implement Section 2 as written. |
| 6 — Do next | Task editing in the UI | Section 3.4 (Sub-feature A) | Edit / add / delete / reorder tasks inside Implement, plus prompt preview in Section 3.5. Do not duplicate it — implement Section 3 as written. |
| 7 — Do next | Testing, CI, and GitHub readiness | Sections 4 and 8 | E2E + coverage in Section 4, then LICENSE / CI badges / screenshots in Section 8. |
| 8 — Do next | Publish to npm (`npx ralph-gui`) | Section 9 | Do after Sections 4 and 8 are green. No publish before LICENSE + CI exist. |
| 9 — Do next | Model selection by user preference | Section 10 | Do with Section 6 (token cost). No hardcoded model assignments anywhere — see Section 10.1. |
| Later — do not do yet | Other AI providers, cloud version, GitHub PR integration | — | Big work that hides the core problems above. Explicitly out of scope for this file. |

## How to work through this file

- Work in the repo root, one priority at a time, in the roadmap order above. Section 1 first after the Section 6.2 quick wins, because Sections 2 and 3 depend on its run-state model.
- Follow the repo's own rules in `AGENTS.md` and `openspec/project.md`:
  - TypeScript strict, no `any`. ESLint `typescript-eslint` recommended.
  - `tasks.md` is the single source of truth for tasks. Only the runner ticks a checkbox, and only after validators pass.
  - Tests never spawn the real `claude` binary and never touch the network. Use the fakes in `tests/fakes/` (`fake-claude.ts`, `fake-pty.ts`).
  - Every requirement scenario maps to at least one Vitest test.
- For each section, create an OpenSpec change first, e.g. `openspec/changes/pause-resume/`, `openspec/changes/history-cost/`, `openspec/changes/workflow-ux/`, `openspec/changes/testing-reliability/`, with `proposal.md`, `tasks.md`, and `specs/**/spec.md` deltas. Then implement `tasks.md` in order.
- After every section, run and keep green:
  ```bash
  npm run typecheck
  npm test
  npm run lint
  npm run build
  ```
- Do not break existing behaviour: branch isolation, one commit per passing task, `runBudgetUsd`, `maxAttemptsPerTask`, reviewer agent, parallel agents (2–4 worktrees), and the existing SSE event shapes must keep working. New events/fields are additive unless the section explicitly says otherwise.
- Do not invent APIs, file formats, or Claude CLI flags. If a Claude `stream-json` field is not present in the current code, check it live with a fake first, then document what you found.

---

## 1. Pause, resume, and recovery

### 1.1 Current state (verified in code)

- `src/core/runner.ts` — `BaseRun` has only `start()` / `stop()`. `stop()` kills the Claude process tree, aborts via `AbortController`, and the run ends as `stopped`. There is no pause.
- `src/core/events.ts` — `RunStatus = 'running' | 'completed' | 'failed' | 'blocked' | 'budget_exceeded' | 'stopped' | 'error'`. No `paused` / `interrupted`.
- `src/server/app.ts` — one global `activeRun`, `runs: Map<string, Run>`, `MAX_KEPT_RUNS = 20`, all in memory. `GET /api/runs/:id` and `POST /api/runs/:id/stop` exist. No pause/resume endpoint. Restarting the server loses the active run.
- `src/core/events.ts` — `EventLog` appends every event to `<repo>/.ralph/runs/<runId>.jsonl`. That file is a log for replay, not resumable state.
- `src/core/history.ts` — `summarize()` returns status `incomplete` when there is no `run_finished` event and the run is not the active run. There is no way to resume an `incomplete` run.
- `src/core/runner.ts` — `ImplementRun.execute()` keeps in-memory state only: `taskStatus`, `attempt` per task, `totalCostUsd`, `lastGood` commit, `session` (`ReviewSession`), `isolation`, queue position. None of it is persisted.
- UI: `web/src/runState.ts` `useRun` has `start` / `attach` / `stop` only. `web/src/screens/ImplementScreen.tsx` shows Run / Stop only.

### 1.2 Problem

A long loop run cannot be paused for lunch, a laptop sleep, or a server restart. Stop is destructive for progress in flight: the current task rolls back, and the user must re-select tasks and re-run from scratch. After a crash there is no recovery path at all.

### 1.3 Goal

Pause a run between tasks (and, if safe, mid-attempt), resume it later in the same server session and after a server restart, and recover cleanly from a crash without losing committed work or double-spending budget.

### 1.4 Design — persistent run state

Add a state file next to the log, written atomically (temp file + rename, same pattern as `writeConfig` in `src/core/config.ts`):

```
<repo>/.ralph/runs/<runId>.state.json
```

Contents (minimum — add fields only if the runner actually needs them):

```json
{
  "runId": "20261202T...",
  "kind": "implement",
  "status": "paused",
  "change": "my-change",
  "taskIds": ["1.1", "1.2"],
  "mode": "loop",
  "model": "sonnet",
  "agents": 1,
  "configSnapshot": { "runBudgetUsd": 5, "maxAttemptsPerTask": 5, "validators": [], "reviewer": "off" },
  "totalCostUsd": 1.23,
  "taskStatus": { "1.1": "done", "1.2": "running" },
  "attempts": { "1.2": 2 },
  "sessionId": "…",
  "branch": "ralph/<id>",
  "baseBranch": "main",
  "lastGoodCommit": "abc123…",
  "createdAt": "…",
  "updatedAt": "…"
}
```

Rules:

- Write/update the state file on `run_started`, every `task_finished`, every `attempt_finished`, and on pause / stop / crash detection. Never on every log line.
- `totalCostUsd` in the state file is the source of truth on resume. Remaining budget on resume = `configSnapshot.runBudgetUsd - totalCostUsd`. Never reset the budget on resume.
- `attempts` per task must survive resume. A task that already used 3 of 5 attempts resumes with 2 left.
- Done tasks are never re-run on resume. The queue on resume is: selected tasks, in file order, minus `done`, minus tasks whose dependency ended unsuccessfully (reuse `scheduler.ts` / `dependencyProblems` / `failedDependency` logic).
- Do not persist secrets, prompts containing secrets, or full Claude output in the state file. The `.jsonl` log stays the output record.

### 1.5 Pause semantics — decide this first, then implement

- **Pause is a task-boundary pause by default.** When Pause is pressed, finish the current Claude attempt if one is in flight, do not start the next task, and persist state. Do not roll back the current task unless it already failed validation (existing rollback rules in `runner.ts` still apply).
- **Mid-attempt pause:** if the user pauses while Claude is running, kill the Claude process tree exactly like `stop()` does today (`killClaude` / `killProcessTree`), but mark the task as `paused`, not `failed` / `stopped`, and do not count that killed attempt as a failed attempt unless validators had already run and failed. Document the choice in the change proposal.
- **Parallel runs (agents 2–4):** pause stops all agents. Persist each task's worktree path in the state file. On resume, either re-attach to the existing worktree if it still exists and is clean, or recreate it from `lastGoodCommit` and discard the in-progress worktree work (document which one you chose — re-attach is preferred, recreate is acceptable if re-attach is unsafe).
- **Plan / Validate / Archive runs:** pause is optional for these. At minimum, Plan and Validate must not break when a pause is requested — return a clear `400 "pause is only supported for implement runs"` rather than hanging. If pause for Plan is cheap (it is a single Claude call), implement it the same way; if not, leave it out and say so.
- **Stop vs Pause:** Stop stays destructive and terminal (current behaviour). Pause is resumable. The UI must label them differently and confirm Stop, not Pause.

### 1.6 API changes

Add to `src/server/app.ts` (keep the existing `busy()` / 409 rule: only one active run at a time):

- `POST /api/runs/:id/pause` → `200 { id, status: "paused" }`, `404` if unknown, `409` if not running, `400` if kind does not support pause.
- `POST /api/runs/:id/resume` → `202 { runId }` (same id, not a new id), `404` if unknown, `409` if another run is active, `400` if the state file is missing/corrupt or the git state no longer matches (see 1.7).
- `GET /api/runs/:id/state` → returns the parsed state file, or `404`. Used by the UI to show "Resume" without starting a run.
- Extend `GET /api/workspace` / `GET /api/history` responses to include `resumableRuns` / `paused` runs, or add `GET /api/runs/resumable`. Pick one, document it, and use it in the UI. Do not add both.
- New SSE events in `src/core/events.ts` (additive):
  - `{ type: "run_paused", status: "paused", totalCostUsd }`
  - `{ type: "run_resumed", status: "running" }`
  - `{ type: "run_interrupted", reason: string }` — emitted when a run is discovered interrupted on startup (see 1.8).
- Update `Run` interface in `events.ts`: add `pause(): void` and `resume(): Promise<RunStatus>` (or a `pause`/`resume` pair on `BaseRun` only — document the surface you chose). `web/src/api.ts` must gain `pauseRun(runId)` / `resumeRun(runId)` / `getRunState(runId)`.

### 1.7 Resume preconditions — refuse loudly, never silently redo work

Before resuming, check and refuse with a clear `400` message if any of these fail:

- The run branch `ralph/<id>` still exists and HEAD is still `lastGoodCommit` (or a descendant that is only the review session's own commits — do not resume if the user has committed unrelated work on top).
- `tasks.md` for the change has not changed since pause, except for the runner's own ticks. If it changed, refuse resume and tell the user to start a new run. Do not try to merge task edits.
- The change folder still exists. The config is still valid (`loadConfig` must pass).
- No other run is active.

On successful resume: re-create the `ImplementRun` from the state file (new constructor/factory, e.g. `resumeRunner(state, deps)` in `runner.ts` — do not hack the existing constructor with optional half-filled fields), re-attach to the existing review session via `pendingSessionForBranch` / `loadSession` in `review.ts`, restore `lastGood`, restore `totalCostUsd`, and continue the queue.

### 1.8 Crash / restart recovery

- On server startup in `src/cli.ts` / `createApp`, scan `<repo>/.ralph/runs/*.state.json`.
- Any state with `status: "running"` at startup is a crash/interruption: rewrite it to `status: "interrupted"`, keep the log, and surface it in the UI (Overview banner + History row). Never auto-resume on startup — resuming spends money and runs Claude, it needs an explicit user click.
- Any state with `status: "paused"` survives restart unchanged and is resumable.
- Add a `Discard interrupted run` action that deletes the state file (and optionally the branch, with the same confirm flow as Discard run in Review) — never delete source files or the `.jsonl` log without asking.

### 1.9 UI changes

- `web/src/screens/ImplementScreen.tsx`, `PlanScreen.tsx`, `ValidateScreen.tsx`: add Pause button next to Stop while running, Resume button when a paused/interrupted run exists for the current change.
- `web/src/screens/OverviewScreen.tsx`: banner if a paused/interrupted run exists for this repo, with Resume / Discard.
- `web/src/runState.ts`: add `paused` to `UseRun`, handle `run_paused` / `run_resumed` events in `reduceRunEvent`, keep `totalCostUsd` and `taskStatus` across pause/resume (do not reset state on attach).
- Show remaining budget and attempts-left per current task while paused, so the user can decide whether resuming is worth it.

### 1.10 Tests to add

- `tests/core/runner-pause.test.ts` (new) or extend `tests/core/runner.test.ts`: pause between tasks, resume skips done tasks, resume preserves `totalCostUsd` and attempts, resume refuses when `tasks.md` changed, resume refuses when branch HEAD moved.
- `tests/core/run-state.test.ts` (new): state file round-trip, atomic write, corrupt state file is rejected, not crashed on.
- `tests/server/pause-resume-api.test.ts` (new): `POST /pause`, `POST /resume`, `GET /state`, 404/409/400 cases, second run while paused run exists is still blocked only while a run is active, not while one is merely paused.
- `tests/ui/pause-resume.test.tsx` (new): Pause button appears while running, Resume appears for a paused run, Stop still ends the run.
- Existing tests in `tests/core/runner.test.ts`, `tests/server/app.test.ts`, `tests/ui/implement.test.tsx` must stay green. Update them only if an event shape you added requires it, and note the change in the proposal.

### 1.11 Non-goals for this section

- No scheduled / automatic resume. No resume across different repos. No pause for the built-in Terminal (`src/core/terminal.ts`).
- No changing the budget model, no changing `maxAttemptsPerTask` semantics.

---

## 2. History and cost are too thin

### 2.1 Current state (verified in code)

- `src/core/history.ts` — `MAX_HISTORY = 200`, `readHistory()` reads all `<repo>/.ralph/runs/*.jsonl`, `summarize()` builds `RunSummary { id, kind, mode?, change?, model?, status, startedAt, finishedAt?, durationMs?, totalCostUsd, tasks: { done, failed, blocked, stopped } }`. `costTotals()` returns only `today / last7Days / allTime`.
- `src/core/claude.ts` — `parseStreamLine()` extracts only `total_cost_usd` and `is_error` from the `result` event. Token counts are dropped even if Claude sends them.
- `web/src/screens/HistoryScreen.tsx` — a plain table: Started, Kind, Change, Mode, Model, Status, Duration, Cost, Tasks ✓/✗/⛔. No search, filter, sort, pagination, export, or per-task detail. Clicking a run only replays the log via `LogPanel`.
- `src/server/app.ts` — `GET /api/history` takes no query params. `GET /api/runs/:id/log` returns all events.

### 2.2 Problem

The user cannot answer: which task cost the most, which model is cheapest per completed task, why a run failed, how much this change cost in total, or what happened last month. Cost is a single USD number with no tokens, no per-task split, and no way to find an old run.

### 2.3 Goal

History becomes searchable, filterable, and cost-transparent, without slowing down the History screen on a repo with hundreds of runs.

### 2.4 Data — capture tokens and per-task cost first

- In `src/core/claude.ts`, extend `parseStreamLine()` / `ClaudeEvent` result handling to capture, when present in the `stream-json` result event: `input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens` (names may differ by Claude version — check with a fake, log what you find, and store only fields that actually arrive; do not guess field names in production code).
- Extend `attempt_finished` and `review_result` events in `src/core/events.ts` with optional `inputTokens?`, `outputTokens?`, `costUsd` already exists. If tokens are not available from the CLI, store cost only and document that tokens are `null`, not `0`.
- Extend `RunSummary` in `history.ts` with:
  ```ts
  tasksBreakdown?: Array<{ taskId: string; title: string; status: TaskStatus; attempts: number; costUsd: number; durationMs?: number; inputTokens?: number; outputTokens?: number }>
  inputTokens?: number
  outputTokens?: number
  validatorFailures?: number
  ```
  Build `tasksBreakdown` from `task_started` / `task_finished` / `attempt_finished` events already in the `.jsonl` log — do not re-run anything to build it.
- Keep the existing `RunSummary` fields unchanged for backward compatibility.

### 2.5 API changes

- `GET /api/history?change=&kind=&status=&model=&from=&to=&q=&sort=&limit=&offset=`
  - `from` / `to`: ISO dates, inclusive.
  - `q`: substring match on change name, run id, and task titles.
  - `sort`: `startedAt | cost | duration`, `asc | desc` (default `startedAt desc`).
  - `limit`: default `50`, max `200`. `offset`: default `0`. Return `{ runs, totals, totalCount }` — `totalCount` is the count before pagination, so the UI can paginate.
  - Filtering is server-side in `history.ts`, not in the browser. Do not load all 200 logs into the UI and filter there.
- `GET /api/history/export?format=csv|json&<same filters>` → downloadable file, same filtered set, with per-task rows for CSV (one row per task, with run id, change, task, status, attempts, cost, tokens, duration).
- `GET /api/history/stats` → `{ successRate, avgCostPerTask, avgDurationMs, totalRuns, byModel: Record<string, { runs, costUsd, tasksDone }>, byChange: Record<string, { runs, costUsd }>, byStatus: Record<string, number> }`. Compute from the same summaries, no new storage.
- `DELETE /api/runs/:id` → deletes the `.jsonl` log and its `.state.json` (Section 1) only, after the UI confirms. Never deletes source code, branches, or review sessions. Return `404` if unknown.
- Update `web/src/api.ts`: `getHistory(params)`, `exportHistory(params)`, `getHistoryStats()`, `deleteRun(id)`, and extend `HistoryInfo` / `RunSummary` types.

### 2.6 UI changes — `web/src/screens/HistoryScreen.tsx`

- Search box, and filter dropdowns for Change, Kind, Status, Model, plus date inputs for From / To. Filters persist in the URL query string or `localStorage` per repo — pick one and document it.
- Sortable column headers for Started, Cost, Duration. Pagination controls (Prev / Next, "Showing X–Y of Z").
- Per-run detail: clicking a run opens a detail panel (not just the log) showing the task breakdown table, per-task cost / attempts / duration, validator failures, reviewer verdicts if present, and total tokens if captured.
- Export button (CSV / JSON) that downloads the currently filtered set.
- Delete run button in the detail panel, with confirm.
- Stats strip above the table: success rate, avg cost per completed task, total runs, cost by model (small list, no chart library — do not add a chart dependency for this).
- Empty states: "No runs match these filters" with a Clear filters button, distinct from "No runs yet".
- Keep the existing totals card (Today / Last 7 days / All time). Add a "This change" total when a Change filter is active.

### 2.7 Retention and performance

- Add retention to config or a constant with a comment: keep at most `MAX_HISTORY` summaries in the API response, but do not silently delete old `.jsonl` files on read. If pruning is added, it must be an explicit user action (a Prune button in History, or a CLI flag) — never automatic deletion on startup.
- `readHistory()` currently reads and parses every `.jsonl` file. For the filtered endpoint, first read only the first and last lines needed for `run_started` / `run_finished` if that is enough to filter, and only parse full logs for runs that will be returned. If that optimisation is too invasive, document the cost and keep full parsing, but add a test with 200 fake runs to prove the endpoint stays under 1s locally.
- Validator output in the log can be large (already truncated at 200k in `validators.ts`). The History detail view must show a "truncated" notice when output was cut, not silently show a partial log as complete.

### 2.8 Tests to add

- `tests/core/history.test.ts`: extend — per-task breakdown, token fields when present, filter by change/status/model/date, sort, pagination, stats calculation, export row shape.
- `tests/server/history-api.test.ts` (new): query-param validation (`400` on bad date / bad sort / limit > 200), export CSV header + rows, delete run removes only log/state files.
- `tests/core/claude.test.ts`: extend — token fields parsed when present, ignored safely when absent, no crash on unknown result fields.
- `tests/ui/history.test.tsx` (new) or extend existing: search/filter controls call the API with the right params, pagination works, detail panel shows task breakdown, export button triggers download.
- Add a fixture with a fake run log containing 3 tasks, 2 models, and a reviewer verdict, and reuse it across core/server/UI tests.

### 2.9 Non-goals for this section

- No charts library, no external analytics, no sending cost data anywhere. No per-user billing, no budget forecasting (a simple "at this rate" hint in the UI is allowed, a forecast model is not).

---

## 3. UX gaps in the workflow itself

### 3.1 Current state (verified in code)

- `web/src/screens/ImplementScreen.tsx` — tasks are a checkbox list: select, Run, Stop, Archive. No edit, add, delete, or reorder. Task body is not shown in the list, only `id` + `title` + status pill.
- `web/src/screens/PlanScreen.tsx` + `PUT /api/changes/:name/files` in `app.ts` — plan files (`proposal.md`, `tasks.md`, spec deltas) are editable as raw text in the browser, confined to `openspec/changes/<name>/` via `resolveInsideChange`. There is no task-level editor.
- `src/core/tasks-file.ts` — `parseTasks()`, `setTaskDone()`, `restoreCheckboxes()` exist. There is no `insertTask`, `updateTask`, `deleteTask`, or `moveTask`. `TASK_RE` is `/^(\s*)- \[( |x|X)\] (\d+(?:\.\d+)*)\s+(.*)$/`.
- `src/core/prompts.ts` — `buildImplementPrompt`, `buildPlanPrompt`, `buildConflictPrompt` build the prompts sent to Claude. The UI never shows them. The only per-run customisation is model picker + retry note (`prepareRetry` in `review.ts`).
- `web/src/runState.ts` — `MAX_LOG_LINES = 5000`, no notifications, no sound, no document-title update on finish.
- `web/src/styles.css` — dark mode only via `@media (prefers-color-scheme: dark)`. No manual toggle. No keyboard-shortcut handling in the UI.

### 3.2 Problem

The user has to leave the app to edit `tasks.md` by hand, cannot see what Claude is actually being asked to do, and gets no signal when a long run finishes unless they are watching the tab.

### 3.3 Goal

Do the common workflow edits inside the app, see the exact prompt before spending money, and get notified when a run ends — without turning the app into a full markdown editor or IDE.

### 3.4 Sub-feature A — Task management in the Implement screen

Implement in this order: edit → add → delete → reorder. Each one is independently shippable.

- **Edit task:** click a task title/body to expand it. Show the full `body` (including `Files:` / `After:` hints) in a textarea, plus Title field. Save writes back to `tasks.md` via a new API (below). Validate on save: title non-empty, id unchanged, `Files:` paths still parse, `After:` ids still exist (warn, do not block, if an `After:` id is unknown — reuse the warning style from `scheduler.ts`).
- **Add task:** "Add task" button at the bottom of the list. Auto-assign the next id in the current section (e.g. after `2.3` comes `2.4`; if the section is empty, `1.1`). New task starts unchecked / open. Insert it after the last task in that section, preserving every other byte in the file.
- **Delete task:** only for tasks that are not `done` and not part of a pending review session. Confirm in the UI. Deleting a task that other tasks depend on via `After:` must warn and list the dependents, and require a second confirm.
- **Reorder task:** Up / Down buttons per task (no drag-and-drop in v1). Reordering moves the whole task block (title line + indented body lines) as a unit. Reordering a task with `After:` dependencies must warn if the new order contradicts the dependency (e.g. a task now appears before a task it depends on) — warn, do not block, and keep the scheduler as the authority at run time.
- **Core helpers — add to `src/core/tasks-file.ts`, with tests first:**
  - `updateTask(markdown, id, { title, body })`
  - `insertTask(markdown, task)` 
  - `deleteTask(markdown, id)`
  - `moveTask(markdown, id, direction: "up" | "down")`
  - All four must preserve every other byte in the file (same approach as `setTaskDone` / `splitLines` with offsets). Do not reformat the file.
- **API — add to `src/server/app.ts`:**
  - `PATCH /api/changes/:name/tasks/:taskId` — `{ title?, body? }`
  - `POST /api/changes/:name/tasks` — `{ title, body?, section? }` → returns the created task with its assigned id
  - `DELETE /api/changes/:name/tasks/:taskId`
  - `POST /api/changes/:name/tasks/:taskId/move` — `{ direction: "up" | "down" }`
  - All four: `400` on invalid change/task/body, `404` on unknown change/task, `409` if a run is active (same `busy()` rule as other writes — do not allow task edits mid-run).
- **UI:** update `web/src/api.ts` (`updateTask`, `addTask`, `deleteTask`, `moveTask`), `ImplementScreen.tsx` (expandable rows, edit form, add/delete/move buttons), and `tests/ui/implement.test.tsx`.

### 3.5 Sub-feature B — Prompt transparency

- Add a "View prompt" button on Plan, Implement, and Review → Retry.
- It shows the exact prompt that will be sent (or was sent, for a finished run) in a read-only modal, with a Copy button. Build it with the same functions the runner uses (`buildPlanPrompt`, `buildImplementPrompt`, `buildConflictPrompt` in `prompts.ts`) — do not duplicate prompt construction in the UI.
- Add an API to preview without starting a run:
  - `POST /api/plan/preview` — `{ idea }` → `{ prompt }`
  - `POST /api/runs/preview` — `{ change, taskIds, mode }` → `{ prompt }` (for the first selected task, labelled as such)
- Add a per-task "Extra instruction" field in the Implement screen (a textarea above Run, or per-task when expanded). It is passed as `extraInstructions` in `POST /api/runs` and appended to the implement prompt for every attempt in that run. It is not written into `tasks.md` unless the user explicitly clicks "Save to task" — default is run-only. Document this distinction in the UI label.
- Acceptance: the previewed prompt and the prompt actually sent must be byte-identical for the same inputs. Add a test that asserts this for one plan and one implement case.

### 3.6 Sub-feature C — Notifications when a run finishes

- Use the browser Notification API only, no external service, no email, no webhook in this section.
- Add a bell / notification toggle in Settings (`web/src/screens/SettingsScreen.tsx`), persisted in `localStorage` per browser. Default off. When on, request permission on first enable and explain that the user can revoke it in the browser.
- On `run_finished` in `useRun` (`web/src/runState.ts`): if notifications are on and the tab is not visible (`document.hidden`), show a notification: `Ralph GUI — <kind> run <status> — <change> — $<cost>`. Clicking it focuses the tab.
- Also update `document.title` while a run is running (`▶ Running… — Ralph GUI`) and on finish (`✓ Done / ✗ Failed — Ralph GUI`), and restore it when the user returns. This works even if notifications are off.
- Optional, small: a short sound toggle in Settings (default off, use a tiny built-in beep via WebAudio, do not add an audio file asset). If this complicates the change, drop sound and keep notifications + title only — note the decision in the proposal.
- Tests: UI test that `document.title` changes on `run_finished`, and that no Notification is constructed when the toggle is off or permission is denied. Do not test the real Notification API beyond a mock.

### 3.7 Sub-feature D — Theme toggle and keyboard shortcuts

- **Theme:** add a Light / Dark / System toggle in the header (`web/src/App.tsx`). Persist in `localStorage`. Implement by setting `data-theme` on `<html>` and extending the existing CSS variables in `web/src/styles.css` — do not duplicate the whole stylesheet. System remains the default.
- **Shortcuts (only when not typing in an input/textarea):**
  - `Ctrl/Cmd + Enter` — Run selected tasks (Implement) / Start plan (Plan)
  - `Esc` — close modal / dialog
  - `1–9` — switch tabs? Only if it does not conflict with typing; if in doubt, skip number shortcuts and document why.
  - Show the shortcuts in a small "Shortcuts" link in the footer/header that opens a modal listing them.
- Tests: theme toggle persists and applies `data-theme`, shortcut handler ignores keypresses inside inputs.

### 3.8 Sub-feature E — Plan / archive preview (small, do after A–D)

- On the Plan screen, after a plan run finishes, show a summary of the new change: proposal first lines, task count, spec delta files changed — with links to open each file in the editor. Do not auto-open the editor.
- On Archive, before confirming, show the spec merge preview: which requirements will be ADDED / MODIFIED / REMOVED, using `computeSpecMerge` in `archive.ts` (dry-run, no writes). The existing Archive dialog already asks for open-task allowance — add the preview list to that dialog.

### 3.9 Tests to add

- `tests/core/tasks-file.test.ts`: extend — update/insert/delete/move, byte-preservation, `After:` / `Files:` hints survive edits, moving a task does not change its checkbox state.
- `tests/server/tasks-api.test.ts` (new): all four task endpoints, 400/404/409 cases, edit while a run is active is refused.
- `tests/ui/implement.test.tsx`: extend — expand task, edit and save, add task gets the next id, delete warns on dependents, move up/down changes order.
- `tests/ui/prompt-preview.test.tsx` (new): preview matches the prompt the runner builds.
- Keep `PUT /api/changes/:name/files` behaviour unchanged — task editing is additive, not a replacement for raw file editing.

### 3.10 Non-goals for this section

- No full markdown editor, syntax highlighting, or collaborative editing. No drag-and-drop reordering in v1. No prompt templates library, no saved prompts. No email / Slack / webhook notifications.

---

## 4. Testing and reliability

### 4.1 Current state (verified in code)

- `vitest.config.ts`, `tests/core/`, `tests/server/`, `tests/ui/`, `tests/fakes/`, `tests/smoke.test.ts` — good unit + UI coverage, fakes for Claude and PTY, no real `claude` spawn in tests.
- No end-to-end test, no Playwright / browser test, no CI workflow (no `.github/` directory in the repo root), no coverage threshold.
- `src/core/validators.ts` — `runValidators` runs commands sequentially via `shell: true`, output capped at 200k chars, no per-validator timeout. A hanging validator hangs the run until Stop.
- `src/core/worktree.ts` / `runner.ts` — parallel worktrees are removed in a `finally` block, but if the server process is killed (`SIGKILL`, crash, laptop off) they are orphaned under `~/.ralph-gui/worktrees/`. No prune command.
- `src/core/history.ts` + `EventLog` — run logs grow without rotation. `MAX_HISTORY = 200` caps the API response, not disk usage.
- `src/server/app.ts` — no `GET /api/health`, no request-size limit documented for `PUT /api/changes/:name/files` or `PUT /api/config`.
- `web/src/runState.ts` — `MAX_LOG_LINES = 5000`, log is capped in memory, but a very large diff / validator output is still fetched in full via `GET /api/reviews/:id/tasks/:taskId/diff`.

### 4.2 Problem

The suite proves the logic works in isolation, but nothing proves the whole app works in a real browser, nothing runs the suite automatically on every push, and a hanging validator, a killed server, or a huge repo can leave the app stuck or leaking disk/worktrees.

### 4.3 Goal

Add a thin E2E layer, CI, coverage guardrails, and the reliability fixes that stop the app from hanging or leaking — without slowing down the existing fast Vitest suite.

### 4.4 A — End-to-end tests (Playwright)

- Add Playwright as a devDependency. Do not add it to `dependencies`.
- Config: `playwright.config.ts` at repo root, `testDir: "tests/e2e"`, base URL `http://127.0.0.1:4317`, one Chromium project only in v1.
- Test server: start the real server in E2E with the fake Claude injected via `RunnerDeps` (same pattern as existing server tests — `createApp({ deps: { spawnClaude: fake } })`), against a temp git repo fixture created per test. Never spawn the real `claude` binary, never touch the network, never touch the user's real repos.
- Scenarios to cover (minimum):
  1. Happy path: open repo → Initialize OpenSpec → Plan (fake Claude writes a change) → Implement one task (fake passes validators) → Review → Accept → Merge.
  2. Pause/resume: start an implement run, pause it, resume it, it completes (depends on Section 1 — if Section 1 is not done yet, write this test after it).
  3. History: run a fake run, open History, filter by change, open the run detail, export CSV.
  4. Failure path: fake Claude fails validators in loop mode, task ends `blocked`, run stops, UI shows the failure.
- Scripts in `package.json`: `"test:e2e": "playwright test"`, `"test:e2e:ui": "playwright test --ui"`. Keep `npm test` as Vitest only, so the fast suite stays fast. Document both in README Development section.
- Add `tests/e2e/README.md` (short): how to run, what the fake does, how to add a scenario.

### 4.5 B — CI and coverage

- Add `.github/workflows/ci.yml`:
  ```yaml
  # Node 20 and 22, npm ci, typecheck, lint, test (Vitest), build.
  # E2E runs on ubuntu-latest only, in a separate job, after the Vitest job passes.
  ```
  Use `actions/checkout@v4`, `actions/setup-node@v4` with npm cache. No secrets needed.
- Add coverage in `vitest.config.ts`:
  - Provider: `v8` (default is fine — document if you choose another).
  - Thresholds to start with (raise later, do not set them so high the suite fails on day one): lines 70%, functions 70%, branches 60% for `src/core/` and `src/server/` only. Exclude `web/` from the threshold in v1, or set a lower separate threshold and note it — do not fake coverage by excluding files that are actually tested.
  - Script: `"test:coverage": "vitest run --coverage"`.
  - CI fails if coverage drops below the thresholds.
- Add a coverage badge / CI badge to the top of `README.md` once CI exists and is green. Do not add the badge before the first green run.

### 4.6 C — Reliability fixes

Implement in this order:

1. **Validator timeout.** Add `validatorTimeoutMs` to `RalphConfig` in `src/core/config.ts` (default: `600000` — 10 minutes, configurable per validator? No — one global timeout in v1, document it). Pass it through `runValidators` in `validators.ts` to `defaultExec` (kill the process tree on timeout via `killProcessTree`, same as abort). On timeout, the validator result is `{ passed: false, output: "Timed out after …ms" }`, not a hang. Add a test with a fake exec that never resolves.
2. **Health endpoint.** `GET /api/health` in `app.ts` → `{ ok: true, version: <package.json version>, claude: "ok" | "missing" }`. It must not require a workspace or start a run. Use it in E2E setup to wait for the server.
3. **Orphan worktree prune.** Add `pruneWorktrees(root)` in `worktree.ts` (reuse `removeRunWorktrees` logic) + `POST /api/worktrees/prune` (returns `{ removed: string[] }`) + a "Prune orphan worktrees" button in Settings. Also run the prune scan on server startup for worktrees whose run id no longer has a live run or a paused state — never delete a worktree belonging to a paused run (Section 1). Add a test that creates a fake orphan worktree and prunes it.
4. **Log rotation / retention.** Add a `retentionDays` setting (default: `90`, `0` = keep forever) in config, and a prune function in `history.ts` that deletes `.jsonl` + `.state.json` files older than the retention period. It runs only when the user clicks Prune in History/Settings, or on server startup if the user opted in — default is manual only. Never delete logs for a paused/interrupted run.
5. **Request size limits.** Add an explicit JSON body size limit to the Hono app (document the value, e.g. 1 MB for config, 5 MB for change files) and return `413` with a clear message when exceeded. Test it with an oversized `PUT /api/changes/:name/files`.
6. **Large diff / log handling.** `GET /api/reviews/:id/tasks/:taskId/diff` and `GET /api/runs/:id/log` must support `?limit=` / `?offset=` or return a `truncated: true` flag when the payload was cut. The UI must show "Output truncated — download the full log" with a download link to the raw `.jsonl` (via the existing log endpoint), instead of silently showing a partial diff as complete. Pick the pagination or the flag approach, document it, and implement it consistently for both endpoints.
7. **SSE reconnect.** In `web/src/api.ts` `subscribe()` and `openTerminalStream()`, handle `EventSource` errors by retrying once with the last seen `seq` / `from` (the server already supports replay via `subscribe(fn, replayFrom)` and terminal `from` param — use them). Do not retry forever; after one retry, show "Connection lost — Reconnect" in the UI.

### 4.7 D — Performance smoke tests

- Add `tests/core/perf-smoke.test.ts` (new, Vitest, not E2E):
  - Parse a generated `tasks.md` with 500 tasks and assert `parseTasks` completes in under 1s.
  - Summarise a generated `.jsonl` log with 10,000 events and assert `summarize` completes in under 1s.
  - Render the Implement task list with 200 tasks in jsdom and assert it does not throw (virtualisation is a follow-up, not required here — note it as a follow-up if this test is slow).
- These tests use generated fixtures in-memory / in a temp dir, never the user's repos.

### 4.8 Tests to add — summary for this section

- `tests/e2e/*.spec.ts` — the 4 scenarios in 4.4.
- `.github/workflows/ci.yml` — CI job + E2E job.
- `tests/core/validators-timeout.test.ts` (new) + extend `tests/core/validators.test.ts`.
- `tests/core/worktree-prune.test.ts` (new).
- `tests/core/history-retention.test.ts` (new).
- `tests/server/health.test.ts` (new) + body-size-limit test in `tests/server/app.test.ts`.
- `tests/core/perf-smoke.test.ts` (new).
- Update `README.md` Development section: `npm test`, `npm run test:coverage`, `npm run test:e2e`, CI badge.

### 4.9 Non-goals for this section

- No load testing, no multi-user testing, no real-Claude E2E. No changing the Vitest setup for existing tests. No adding a chart, analytics, or telemetry library.

---

## Definition of done (for all 4 sections)

- [ ] OpenSpec change folder exists for the section, with proposal, tasks, and spec deltas, and the change is archived after the work lands (or left open with a note saying why).
- [ ] `npm run typecheck`, `npm test`, `npm run lint`, `npm run build` all pass.
- [ ] New API endpoints are documented in `README.md` (table or short section, same style as the existing Configuration / Implement modes sections).
- [ ] New UI strings are in plain English, no hardcoded Arabic, no emojis as UI icons (existing tab icons in `App.tsx` are the exception — follow that file's pattern if you add a tab).
- [ ] No new runtime dependency without a note in the proposal saying why it is needed and what the alternative was. Playwright is dev-only.
- [ ] Manual check (do this, do not skip it): start the app against a temp repo, run one full Plan → Implement → Review → Validate cycle with the real Claude CLI if available, otherwise with the fake, and note the result in the change's `tasks.md`.

---

## 5. AI Commit button — commit uncommitted changes with a Claude-written description

### 5.1 Current state (verified in code)

- `src/core/overview.ts` — `buildOverview()` already returns `git.uncommitted: (await git.dirtyPaths()).length` and `lastCommits` (5). It does not return the file list, only the count.
- `src/core/git.ts` — `dirtyPaths()` returns changed/untracked paths except `.ralph/` (`status --porcelain -z`). `commitAll(subject, body?)` does `git add -A` + `commit --no-verify --allow-empty` and uses the fallback identity `Ralph GUI <ralph-gui@localhost>` if no `user.email`. There is no commit-selected-files method, no `--verify` commit, and no diff method for uncommitted changes.
- `src/core/git-setup.ts` — `makeInitialCommit()` is the only user-facing commit flow, for the first commit only. It previews files via `previewInitialCommit()` / `addDryRun()`.
- `web/src/screens/OverviewScreen.tsx` — Repository card shows `branch`, `upstream ↑/↓`, `{n} uncommitted`, and the last commits. No commit button, no file list.
- `src/core/runs.ts` — `PlanRun`, `ValidateRun`, `ArchiveRun` all extend `BaseRun` in `runner.ts`. There is no commit run. `src/core/claude.ts` — `buildClaudeArgs(prompt, { allowedTools, model }, maxBudgetUsd)` is the only way to call Claude.
- No existing code generates a commit message. Task commits use a fixed format `ralph: <id> <title>` (`taskCommitMessage` in `git.ts`).

### 5.2 Goal

On Overview, when there are uncommitted changes, the user clicks one button, Claude writes a proper commit message from the actual diff, the user sees and edits it, then clicks Commit. Nothing is committed without the user seeing the message first.

### 5.3 Design — two steps, never one surprise commit

Step 1 — Preview (cheap, read-only):
1. User clicks **Commit with AI** in the Repository card (only shown when `uncommitted > 0`).
2. UI opens a dialog listing the dirty files (checkboxes, all checked by default), with `+ / -` counts where cheap to get them.
3. UI calls Preview. Server runs a short Claude call (Haiku by default, see 5.4) with only the diff, not the whole repo.
4. Server returns a suggested message. UI shows it in an editable textarea. User can edit, regenerate, or cancel.

Step 2 — Commit (explicit user action only):
5. User clicks **Commit** in the dialog. Server stages only the checked files and commits with the edited message.
6. UI refreshes Overview (uncommitted count goes to 0, new commit appears in last commits).

Rules:
- Never commit on Preview. Never auto-commit after a run. Never commit `.ralph/`, `node_modules/`, or ignored files — reuse `EXCLUDE_RALPH` in `git.ts`.
- Refuse with a clear `400` if: a run is active (`busy()` rule in `app.ts`), HEAD is detached, the repo is on a `ralph/<id>` review branch (commit there would pollute the review — tell the user to finish/merge the review first), or there are no uncommitted changes.
- This commit must run git hooks normally (`--verify`, the default). Do **not** reuse `commitAll()`'s `--no-verify` — that flag exists because validators are already the gate for Ralph task commits. An AI Commit is a human commit, hooks must run. If hooks fail, show the hook output and do not commit.
- If the user has no git identity, use the same fallback as `commitAll()` (`Ralph GUI <ralph-gui@localhost>`) and say so in the dialog. Do not invent an identity from the Claude output.
- The generated message must never contain secrets. The diff sent to Claude must exclude files that look like secrets (reuse the suspicious-file check in `git-setup.ts`: `.env*`, `*.pem`, `*.key`, `id_rsa*`, `*credentials*.json`). If such a file is dirty, exclude its diff from the prompt, list it as "excluded from AI preview", and require the user to explicitly check it before it can be committed.

### 5.4 Claude call — cheapest possible

- New run kind in `src/core/runs.ts`: `CommitMessageRun extends BaseRun`, `kind: "commit-message"`. It does one Claude call and returns, it does not edit files.
- Model: `haiku` by default, always. Do not use the run's configured model. Add `commitModel` to config only if the user asks for it later — in v1, hardcode Haiku with a comment saying why, and allow override via the same `model` picker only in the dialog (Default = Haiku).
- Budget: pass a tiny `--max-budget-usd`, e.g. `0.10`, to `buildClaudeArgs`. Count this cost in History like any other run (it is a run, with a `run_started` / `run_finished` event), so the cost is visible, not hidden.
- Tools: `allowedTools: []` — Claude needs no tools, the diff is inline in the prompt. Do not give it `Read`, `Edit`, `Write`, or `Bash`. If `buildClaudeArgs` requires a non-empty list, pass `['Read']` and document why, but prefer empty.
- Prompt (new function `buildCommitMessagePrompt` in `src/core/prompts.ts`):
  ```
  Write a commit message for the git diff below.
  Format: Conventional Commits, one line subject max 72 chars: type(scope): subject
  Types: feat, fix, docs, style, refactor, test, chore. No other type.
  Then a blank line, then 2-6 bullet lines, one per logical change, no fluff.
  Do not mention AI, Claude, or Ralph GUI. Do not invent files or changes not in the diff.
  Reply with ONLY the commit message, no code fence, no explanation.
  <diff>
  ```
- Diff sent to Claude: `git diff --stat` + `git diff` truncated to 8,000 characters total (first 8,000, with a `...(truncated)` marker — reuse `tail()` / `FAILURE_OUTPUT_LIMIT` pattern in `prompts.ts`, do not invent a new truncation helper). Exclude lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`) and generated files from the diff body, but list them in `--stat` so Claude knows they changed. Never send binary files.
- Add to `src/core/git.ts` (use `execFile`, never a shell, same as all other git methods):
  - `dirtyFiles(): Promise<Array<{ path: string; status: string }>>` — parse `status --porcelain` with status letter (M/A/D/??), not just paths. Extend `dirtyPaths()` or add this next to it, do not break `overview.ts`.
  - `diffStat(): Promise<string>` and `diffUncommitted(limit: number): Promise<string>` — `git diff --stat` and `git diff` (staged + unstaged? Decide: unstaged + staged combined via `git diff HEAD`, document the choice), excluding `.ralph/`.
  - `commitSelected(message: string, files: string[]): Promise<string>` — `git add -- <files>` then `commit --verify -m <message>` (message via `-m` args, never via shell interpolation; split subject/body on blank line into two `-m` args if needed). Return the new hash. Throw `GitError` with hook output on failure.

### 5.5 API changes

Add to `src/server/app.ts`:

- `GET /api/git/status` → `{ branch, uncommitted: number, files: Array<{ path: string; status: string; additions?: number; deletions?: number }> }`. Reuse `dirtyFiles()` + `numstat`-style counts where cheap; if counts are expensive, return them only for files under a size limit and document it. `GET /api/overview` already returns the count — this endpoint returns the list.
- `POST /api/git/commit/preview` → `{ message: string; files: string[]; diffStat: string; model: "haiku"; costUsd: number }`. Body: `{ files?: string[] }` (default: all dirty files). `400` if no files, `409` if a run is active, `400` if on a review branch / detached. Starts a `CommitMessageRun` and waits for it to finish (it is a single short call — do not stream it like an implement run; return the result in the response, with a timeout of 60s).
- `POST /api/git/commit` → `{ commit: string }`. Body: `{ message: string; files: string[] }`. Validate: message non-empty, subject line ≤ 72 chars (warn, do not block, if longer — truncate in the UI, not silently on the server), files must all be dirty (refuse if a file is not dirty anymore, to avoid committing a stale selection). `409` if a run is active. This endpoint does not call Claude at all.
- Update `web/src/api.ts`: `getGitStatus()`, `previewCommitMessage(files?)`, `commitFiles(message, files)`, and extend `Overview` / `GitOverview` types if needed.

### 5.6 UI changes

- `web/src/screens/OverviewScreen.tsx`: in the Repository card, when `uncommitted > 0`, show **Commit with AI** button next to the count. After a successful commit, refresh Overview (reuse `onChanged()` + `load()`).
- New component `web/src/components/CommitDialog.tsx` (follow `ArchiveDialog.tsx` pattern): file checklist, Preview button, generated-message textarea (editable), Regenerate button, Commit / Cancel buttons, error area for hook failures, and a note "Hooks will run. Nothing is committed until you click Commit."
- `web/src/runState.ts`: do not reuse `useRun` streaming for this — Preview is a single request/response. Keep it simple: local `useState` in the dialog.
- Show the cost of the preview (`$0.01` etc.) under the message, from the Preview response, so the user sees even this tiny cost.

### 5.7 Tests to add

- `tests/core/git-commit.test.ts` (new) or extend `tests/core/git.test.ts`: `dirtyFiles()` parses M/A/D/??, `diffUncommitted()` truncates and excludes `.ralph/` and lockfile bodies, `commitSelected()` commits only the selected files, uses `--verify` (assert the args passed to the fake git runner contain `--verify` and do not contain `--no-verify`), hook failure surfaces the error and leaves the tree uncommitted.
- `tests/core/commit-prompt.test.ts` (new): `buildCommitMessagePrompt()` contains the diff, the Conventional Commits instruction, the 72-char rule, and no tool instructions; empty diff is rejected.
- `tests/server/commit-api.test.ts` (new): Preview returns a message and cost, Commit commits with the edited message (not the generated one), 400/409 cases (no files, run active, review branch), secret-looking files are excluded from the prompt (assert the fake Claude never receives their diff).
- `tests/ui/commit-dialog.test.tsx` (new): button appears only when `uncommitted > 0`, file checkboxes deselect a file from the commit, editing the message sends the edited text, Cancel commits nothing.
- Existing `tests/ui/app.test.tsx` / `tests/server/app.test.ts` must stay green.

### 5.8 Non-goals for this section

- No push, no PR creation, no amend, no rebase. No commit signing in v1. No per-file message generation. No automatic commit after a run finishes.

---

## 6. Cheapest token usage with better results — cost problems in the codebase and how to fix them

This section is both a diagnosis (what is expensive today, with file references) and an implementation list for Claude. Work through it after Section 1, because several fixes depend on the run-state model (attempt counts, failure signatures) and on the History cost breakdown in Section 2 (to prove the savings).

### 6.1 How tokens are spent today (verified in code)

Every implement task is a **fresh `claude -p` process** (`src/core/runner.ts` `runClaudeAttempt()`, `src/core/claude.ts` `startClaude()` / `buildClaudeArgs()`). There is no session reuse, no conversation history, and no prompt caching. That means:

| # | Cost problem | Where | Why it costs |
|---|---|---|---|
| 1 | Full context re-read on every attempt | `src/core/prompts.ts` `buildImplementPrompt()` + `src/core/change.ts` `contextPaths()` | Prompt lists `proposal.md` + **all** spec deltas + full `tasks.md` as file paths. Claude must `Read` them all again on attempt 1, 2, 3, 4, 5. Loop mode (`maxAttemptsPerTask: 5` in `config.ts`) multiplies this by 5. |
| 2 | No model routing | `src/core/config.ts` `model?: string`, `src/core/runner.ts` `model = options.model ?? config.model` | Every task uses the same model (default = Claude Code default, usually Sonnet/Opus). A rename, a CSS tweak, and a hard refactor all cost the same. |
| 3 | Reviewer is a second full Claude call | `src/core/reviewer.ts` `DIFF_LIMIT = 60_000`, `buildReviewerPrompt()` | After validators pass, a second Claude reads the task, all specs, and up to 60k chars of diff. In `blocking` mode it can trigger another full implement attempt. Default `reviewerModel` is the run model, not Haiku. |
| 4 | Claude runs validators, then the runner runs them again | `prompts.ts` "Run them yourself before finishing" + `src/core/runner.ts` `runValidators()` + `src/core/validators.ts` (no fail-fast, output capped at 200k) | Double work. Claude's own validator output floods its context, then the runner re-runs the same commands and only the last 4,000 chars (`FAILURE_OUTPUT_LIMIT`) are fed back on retry. |
| 5 | All validators run even if the first fails | `validators.ts` `runValidators()` loops through all validators, no early exit | `typecheck` fails, but `test`, `lint`, `build` still run. Wasted time, and their output is fed back as noise. |
| 6 | No failure deduplication | `runner.ts` `previousFailure` | If attempt 2 fails with the exact same error as attempt 1, attempt 3, 4, 5 still run with the same prompt + same failure. No "same error twice = stop" rule. |
| 7 | Verbose output, no brevity instruction | `prompts.ts`, `templates/plan.ts` `PLAN_PROCEDURE` | Prompts never say "be terse". Claude writes long explanations and summaries on every attempt. `--verbose` is passed in `buildClaudeArgs()` (`-p … --output-format stream-json --verbose`). |
| 8 | Parallel agents duplicate context | `runner.ts` `parallelEnv()`, `worktree.ts` | Agents 2–4 each get the full spec context and each re-reads the same files in their own worktree. Independent tasks share almost no context. |
| 9 | Plan prompt is huge | `templates/plan.ts` `PLAN_PROCEDURE` (~1,500 words) + `buildPlanPrompt()` adds full `openspec/project.md` | Every Plan run re-sends the whole procedure + project file, even for a tiny idea. |
| 10 | Token counts are not even captured | `src/core/claude.ts` `parseStreamLine()` | Only `total_cost_usd` is extracted from the `result` event. Input/output tokens are dropped, so Section 2 cannot prove which fix saved what. Fix this first (Section 2.4) or the savings are unmeasurable. |

### 6.2 Quick wins — do these first, biggest saving for least risk

1. **Reviewer defaults to Haiku.** In `config.ts`, change the effective default: `reviewerModel` defaults to `"haiku"` when unset, not to the run model. Update README Configuration table. Expected saving: reviewer is ~50–70% cheaper per task. Test: reviewer still blocks on high/medium in `blocking` mode.
2. **Do not let Claude run the full validators.** Change `buildImplementPrompt()` in `prompts.ts`: replace "Run them yourself before finishing" with "Run ONLY the single most relevant test for the files you changed (e.g. `npx vitest <file>`). Do NOT run the full test suite, typecheck, lint, or build — the runner runs those after you finish." The runner is the authority (it already is in `runner.ts`). Expected saving: one full `npm test` / `build` output per attempt, out of Claude's context.
3. **Fail-fast validators.** In `validators.ts`, add `failFast: true` by default to `runValidators()`: stop after the first failing validator, return the results so far. Add a config flag `failFastValidators` (default `true`) in `config.ts` for users who want all results. Expected saving: no wasted `test`/`lint`/`build` runs after a `typecheck` failure.
4. **Terse output instruction.** Add one line to every implement / plan / reviewer prompt (in `prompts.ts` / `reviewer.ts` / `templates/plan.ts`): "Be terse. Do not explain your changes, do not write a summary, do not add preamble. Output code and test changes only, plus at most 3 lines if a decision needs explaining." Measure output tokens before/after in History (Section 2).
5. **Lower the default retry cap.** Change `DEFAULT_CONFIG.maxAttemptsPerTask` in `config.ts` from `5` to `3`. Keep `5` configurable. A task that fails 3 times with the same prompt rarely passes on attempt 4–5 — it needs a human note or a model escalation, not more of the same. Update README.
6. **Truncate the reviewer diff harder.** Change `DIFF_LIMIT` in `reviewer.ts` from `60_000` to `15_000` characters, and truncate to the hunks touching the task's `Files:` hint (from `tasks-file.ts` `parseHints()`), not just the first 15k chars. If the diff is larger, the reviewer prompt must say so and tell Claude to `Read` the specific files listed.

### 6.3 Medium fixes — context pruning and model routing

7. **Only send relevant specs, not all specs.** Replace `contextPaths()` in `change.ts` (or add `relevantContextPaths(task)` next to it) with:
   - Always include: the task's own `tasks.md` entry (just that task, not the full file — the prompt already says "for context only" and sends the whole file).
   - Include a spec delta file only if its domain/requirement text mentions one of the task's `Files:` paths, or the task title keywords overlap the requirement name. If no spec matches, include the proposal only and say so.
   - Add a test with a change that has 3 spec domains and a task touching 1 domain: the prompt must list 1 spec file, not 3.
   - Fallback: if relevance matching finds nothing, send all specs (current behaviour) and log a warning — never send zero context.
8. **Model routing by task size.** Add to `config.ts`:
   ```json
   { "modelRouting": "auto", "cheapModel": "haiku", "defaultModel": "sonnet" }
   ```
   - `auto` rule (v1, document it): if the task's `Files:` list has ≤ 2 files and the task title/body contains no word like "refactor", "migration", "architecture", "auth", "payment", use `cheapModel` (Haiku). Otherwise use `defaultModel` / configured `model`.
   - On a `blocked` task (after `maxAttemptsPerTask`), the retry-from-Review path (`prepareRetry` in `review.ts`) escalates one level: Haiku → Sonnet → Opus, and says so in the UI. Never auto-escalate to Opus without the user seeing it in the retry dialog.
   - Add `model` to every `attempt_finished` event (already in `run_started`, not per attempt) so History can prove routing saved money.
9. **Stop on repeated failure.** In `runner.ts` `runTask()`, hash the failure signature (validator id + first 200 chars of normalised output, stripped of timestamps/paths). If the same signature appears twice in a row, end the task as `blocked` immediately with the log line "Same failure twice — stopping, needs a human note or a different approach." Do not spend attempts 3–5 on an identical error. Add a test with a fake validator that always fails identically.
10. **Reviewer only when it matters.** Add config `reviewerWhen: "always" | "non-trivial"` (default `"non-trivial"` in v1? Or keep `"always"` and add the option — pick one, document it). `non-trivial` means: skip the reviewer if the diff is < 50 lines and no test file was changed, or if the task title contains "docs" / "chore". The Review tab must show "Reviewer skipped (trivial change)" instead of a missing verdict, so it does not look like a bug.

### 6.4 Hard fixes — do after 6.2 and 6.3, measure first

11. **Inline small files instead of letting Claude Glob the repo.** When a task's `Files:` list has ≤ 3 files and each file is < 200 lines, inline their current contents in the implement prompt (in a fenced block, with the path as header) instead of telling Claude to `Read` them. This removes a whole round of `Glob` / `Read` tool calls. For larger files, keep the file-path list. Add a size guard: never inline more than 10k chars total per task.
12. **Restrict tools per task.** In `runner.ts`, build the `allowedTools` list per task from its `Files:` hint: `Read`/`Edit`/`Write` are already allowed, but restrict `Bash(...)` to the commands that touch those files (e.g. `Bash(npx vitest <file>)`). This is a safety win too, but for tokens it stops Claude from running broad `grep -r` / full-suite commands that flood context.
13. **Prompt caching / session reuse — investigate, do not assume.** Check what the installed Claude Code CLI actually supports for caching a repeated system prompt / spec context across `-p` calls (e.g. `--continue`, session id, or cache-control headers). Write the finding in the change proposal first. Only implement it if the CLI supports it without a new dependency. If it does not, document that and close the item as "investigated, not available" — do not build a custom cache layer.
14. **Shared context for parallel agents.** When `agents > 1`, generate the spec summary once per run (in `ImplementRun.execute()`, before spawning agents) and pass the same short summary string to each agent, instead of each agent re-reading all specs. This is a follow-up to fix 7 — do not do it before 7 works for a single agent.

### 6.5 How to prove it worked

- Before changing anything, run 3 representative tasks (small, medium, large) on the current code and record in the change proposal: total cost, cost per task, attempts per task, output tokens if available.
- After each quick win (6.2), re-run the same 3 tasks and record the same numbers in History (Section 2 must be done, or record them manually in the proposal).
- Definition of done for this section: same 3 tasks, same validators passing, total cost down by at least 30%, with no increase in `blocked` / `failed` rate. If cost is down but quality is down (more blocked tasks), the fix is a regression — revert it and note why.
- Add a test in `tests/core/prompts.test.ts` (extend it) that asserts: implement prompt for a task with `Files:` hints does not list unrelated spec files, reviewer prompt is ≤ 15k chars of diff, and every prompt contains the terse instruction.

### 6.6 Non-goals for this section

- No switching to a different AI provider, no local model, no fine-tuning. No changing the `runBudgetUsd` default ($5) — routing and pruning must work inside it. No removing the reviewer entirely — making it cheaper and more selective is the goal.

---

## 7. Do Next — Non-Node / multi-language support

### 7.1 Current state (verified in code)

- `src/core/config.ts` — `VALIDATOR_SCRIPTS = ['typecheck', 'test', 'lint', 'build']`, `detectValidators(root)` reads **only** `<root>/package.json` and returns `npm run <name>` for each script that exists. If there is no `package.json`, it returns `[]` and the Validate tab says "No validators found".
- `src/core/config.ts` — `DEFAULT_ALLOWED_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(npm run *)', 'Bash(npm test*)', 'Bash(npx vitest *)']`. Every repo, whatever its language, starts with npm-only shell access.
- `src/core/config.ts` — `DEFAULT_CONFIG` has no language field. `RalphConfig` has no language field. Settings screen (`web/src/screens/SettingsScreen.tsx`) has no language picker.
- `src/core/runner.ts` / `src/core/worktree.ts` — parallel worktree setup `worktreeSetup: "link"` links `node_modules` into each worktree (junction on Windows). There is no equivalent for Python `.venv`, Go module cache, Rust `target/`, or PHP `vendor/`.
- `src/core/prompts.ts` — implement prompt says "These commands must all exit 0" and lists validators, but never names the language or package manager. Claude has to guess it from the repo.
- README says "against any repository" and "If the repo has no `openspec/` folder…". In practice a Python / Go / Rust / PHP repo gets no validators, npm-only tools, and a `node_modules` link that does nothing.

### 7.2 Goal

A Python, Go, Rust, PHP, or Java repo gets the same out-of-the-box experience as a Node repo: validators auto-detected, shell tools scoped to that language, and worktrees that work — without the user having to hand-write `.ralph/config.json` first. Node behaviour must not change.

### 7.3 Design — detect, do not guess

Add language detection in `src/core/config.ts`, next to `detectValidators()`. Detection is file-based, deterministic, and ordered. First match wins, and the result is shown in the UI so the user can see what was detected and override it.

Detection order (v1 — do not add more languages in this section):

| Priority | Language | Detected by (any of these files exists) | Validators detected, in order |
|---|---|---|---|
| 1 | Node | `package.json` | `typecheck`, `test`, `lint`, `build` as `npm run <name>` (current behaviour, unchanged) — if `pnpm-lock.yaml` exists use `pnpm run <name>`, if `yarn.lock` exists use `yarn <name>`, if `bun.lockb` / `bun.lock` exists use `bun run <name>`. Detect the package manager from the lockfile, do not assume npm. |
| 2 | Python | `pyproject.toml`, `requirements.txt`, `pytest.ini`, `setup.py`, `Pipfile` | `test`: `python -m pytest -q` if `pytest.ini` / `pyproject.toml` mentions pytest, else `python -m unittest`; `lint`: `ruff check .` if `ruff.toml` / `pyproject.toml` mentions ruff, else `flake8 .` if configured, else skip; `typecheck`: `mypy .` if `mypy.ini` / `pyproject.toml` mentions mypy, else skip. Only include a validator if its tool/config is present — never invent a command that will fail on first run. |
| 3 | Go | `go.mod` | `test`: `go test ./...`; `lint`: `go vet ./...`; `build`: `go build ./...`; `typecheck`: skip (covered by `go vet` / `go build`). |
| 4 | Rust | `Cargo.toml` | `test`: `cargo test`; `lint`: `cargo clippy -- -D warnings` if clippy is available (check by trying it once at detection time? No — include it only if `.cargo/config.toml` or `Cargo.toml` mentions clippy, otherwise skip and document it); `build`: `cargo build`; `typecheck`: skip (covered by `cargo build`). |
| 5 | PHP | `composer.json` | `test`: `vendor/bin/phpunit` if `phpunit.xml` exists, else `composer test` if that script exists in `composer.json`; `lint`: `vendor/bin/phpstan analyse` if `phpstan.neon` exists, else skip; `build`: skip. |
| 6 | Java | `pom.xml`, `build.gradle`, `build.gradle.kts` | `test`: `mvn test` for Maven, `./gradlew test` for Gradle; `build`: `mvn package -DskipTests` / `./gradlew build -x test`. Only include `lint` if a checkstyle/spotbugs config is present, otherwise skip. |

Rules for detection:
- If a repo has both `package.json` and e.g. `pyproject.toml` (a monorepo / full-stack repo), detect Node as primary and list the other language in the UI as "also detected". Do not try to run two languages' validators in one run in v1 — the user picks one language in Settings, or sets `validators` manually in config (current manual override still wins over detection, always).
- Detection must be read-only and fast: `readFile` / `existsSync` on a fixed list of filenames at the repo root only, no recursive search, no shell commands, no network.
- If no language is detected, return `validators: []` and `language: "unknown"`, exactly as today, with the existing "No validators found" message. Do not fail startup.

### 7.4 Config changes

Add to `src/core/config.ts`:

```ts
export type ProjectLanguage = 'node' | 'python' | 'go' | 'rust' | 'php' | 'java' | 'unknown';
export interface RalphConfig {
  // … existing fields …
  language?: ProjectLanguage; // user override, "auto" is not a stored value — store the resolved language or leave unset
}
```

- `detectLanguage(root): Promise<ProjectLanguage>` — new exported function, tested directly.
- `detectValidators(root, language?)` — extend the existing function to take the detected language (or detect it internally). Keep the old signature working for existing tests: `detectValidators(root)` must still return the Node validators for a Node repo.
- `DEFAULT_ALLOWED_TOOLS` becomes a function: `defaultAllowedTools(language): string[]` — Node keeps the current list exactly. Other languages get the equivalent list, e.g.:
  - Python: `['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(python -m pytest *)', 'Bash(python -m unittest *)', 'Bash(ruff *)', 'Bash(mypy *)']`
  - Go: `['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(go test *)', 'Bash(go vet *)', 'Bash(go build *)', 'Bash(go fmt *)']`
  - Rust: `['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(cargo test *)', 'Bash(cargo clippy *)', 'Bash(cargo build *)', 'Bash(cargo fmt *)']`
  - PHP: `['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(vendor/bin/phpunit *)', 'Bash(composer *)']`
  - Java: `['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(mvn test *)', 'Bash(./gradlew test *)']`
  - Never include a bare `Bash` or `Bash(*)` in any default list. The existing `configWarnings()` check for unrestricted shell must still fire for all languages.
- `loadConfig()` / `mergeConfig()` — if `language` is set in `.ralph/config.json`, validate it against the list above and use it instead of detection. If it is unset, store nothing and resolve it on every load (detection is cheap). `writeConfig()` must accept `language` as a known key — add it to `CONFIG_KEYS`.
- `GET /api/config` response (`configBody()` in `app.ts`) must include `detectedLanguage` and `detectedValidators` (it already returns `detectedValidators` — add the language next to it, do not change the existing field name).
- Settings screen must show: "Detected language: Python (from pyproject.toml)" and a dropdown to override it (Auto / Node / Python / Go / Rust / PHP / Java). Changing it re-detects validators and shows them in the validators list, same as today.

### 7.5 Worktrees and parallel agents

- `worktreeSetup` in `config.ts`: `"link"` today means "link `node_modules`". Change it to mean "link the language's dependency directory, if the language has one":
  - Node: `node_modules` (current behaviour, unchanged)
  - Python: do not link `.venv` (it contains absolute paths and breaks in a worktree) — `"link"` for Python means `"none"` with a note in the log: "Python worktrees do not link .venv; run `pip install -e .` in the worktree if needed." Document this, do not try to copy a venv.
  - Go / Rust / PHP / Java: `"link"` means `"none"` in v1 — module caches are global, not per-repo. Log the same note style as Python.
- `src/core/worktree.ts` `applyWorktreeSetup()` must take the language as a parameter (or read it from config) and implement the rule above. Add a test for each language.
- If `worktreeSetup` is a custom command string (e.g. `"pip install -r requirements.txt"`), it still runs as today, whatever the language. Do not change that path.

### 7.6 Prompts and UI

- `buildImplementPrompt()` in `prompts.ts`: add one line after the task title, from the detected language: `Project language: Python. Use pytest, ruff, and mypy as configured.` (or the equivalent per language). Do not add a paragraph — one line.
- Overview screen: show the detected language as a pill next to the branch (e.g. `Python`), next to the existing branch pill in `OverviewScreen.tsx`.
- Validate screen: when no validators are detected, the message must name the detected language: "No validators found for Python: add a pytest config or set `validators` in `.ralph/config.json`." — not the generic Node-only message it shows today.
- README: update the Configuration table (add `language` row) and the Requirements / Validate sections (list the supported languages and what is auto-detected for each, in a table like 7.3).

### 7.7 Tests to add

- `tests/core/config-language.test.ts` (new): detection for each language from a temp dir with only the marker files (no real Python/Go/etc. installed), package-manager detection from lockfiles (`pnpm-lock.yaml` → `pnpm run`, `yarn.lock` → `yarn`, `bun.lockb` → `bun run`), monorepo picks Node first, unknown repo returns `unknown` + `[]`, manual `language` override wins, manual `validators` override still wins over detection, invalid `language` value is a `ConfigError`.
- `tests/core/validators-language.test.ts` (new) or extend `tests/core/validators.test.ts`: `runValidators` works unchanged for a Python command (`python -m pytest -q`) via the fake exec — no Node-specific code in the validator runner.
- `tests/core/worktree-language.test.ts` (new): `"link"` links `node_modules` for Node, links nothing for Python/Go/Rust, custom setup command still runs.
- `tests/server/config-api.test.ts` (new) or extend `tests/server/app.test.ts`: `GET /api/config` returns `detectedLanguage`, Settings save with `language: "python"` is accepted, unknown language is `400`.
- `tests/ui/settings-language.test.tsx` (new): language picker shows the detected language and the re-detected validators.
- Fixtures: create temp repos per language in the test (empty `pyproject.toml`, `go.mod`, `Cargo.toml`, `composer.json`, `pom.xml`) — do not require the language toolchain to be installed on the machine running the tests.

### 7.8 Non-goals for this section

- No auto-install of toolchains, no Docker per language, no running validators in a container. No multi-language runs (one language per run). No language-specific reviewer prompts beyond the one line in 7.6. No support for Ruby, C#, Swift, or Kotlin in v1 — add them later by extending the table in 7.3, not by redesigning detection.

---

## 8. Do Next — GitHub readiness: LICENSE, CI, screenshots and demo

### 8.1 Current state (verified in code)

- Repo root listing: `AGENTS.md`, `README.md`, `bin/`, `eslint.config.js`, `openspec/`, `package.json`, `package-lock.json`, `scripts/`, `src/`, `tests/`, `tsconfig*.json`, `vitest.config.ts`, `web/`. No `LICENSE` file, no `.github/` directory, no `CHANGELOG.md`, no `CONTRIBUTING.md`, no `docs/` screenshots, no demo GIF/video.
- `package.json`: `"license": "MIT"`, `"version": "0.1.0"`, `"bin": { "ralph-gui": "dist/bin/ralph-gui.js" }`, `"files": ["dist"]`. The package claims MIT but ships no license text.
- README is text-only (18k chars, no images). It describes 9 tabs (Overview, Plan, Implement, Review, Validate, History, Specs, Settings, Terminal) but shows none of them.
- Section 4.5 already specifies the CI workflow and coverage thresholds. This section does **not** duplicate that — it adds the LICENSE, the README presentation, and the screenshots/demo that make the repo look finished. Implement Section 4.5 first, then this section.

### 8.2 Goal

A stranger landing on the GitHub page in 30 seconds understands what Ralph GUI does, sees it working, knows it is MIT-licensed, and sees a green CI badge. No code changes to the app itself in this section, except the README and the files listed below.

### 8.3 LICENSE

- Add `LICENSE` at the repo root, MIT text, copyright line: `Copyright (c) 2026 Mustafa Damisi`. Use the standard MIT text — do not write a custom license, do not change the license in `package.json` (it already says MIT, keep it consistent).
- Add a `LICENSE` check to CI (Section 4.5): fail if `LICENSE` is missing or if `package.json` license and `LICENSE` do not match. A one-line `test -f LICENSE` step is enough — do not add a license-checking dependency.
- Add a short "License" section at the bottom of README: `MIT — see LICENSE`.

### 8.4 CI badge and README presentation

- After the first green CI run (Section 4.5), add badges to the top of README, in this order, on one line:
  ```markdown
  [![CI](https://github.com/MustafaDamisi/ralph-gui/actions/workflows/ci.yml/badge.svg)](https://github.com/MustafaDamisi/ralph-gui/actions/workflows/ci.yml)
  [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
  ```
  Do not add the badge before the first green run. Do not add badges for coverage, downloads, or version until those numbers actually exist.
- Rewrite the top of README (first screen, before Requirements) to this shape, keeping the existing feature list below it:
  - One-line description (keep the current first line).
  - Screenshot of the Implement screen (see 8.5) directly under it.
  - A 5-line "Quick start" (`npm install`, `npm run build`, `node dist/bin/ralph-gui.js <path-to-repo>`), then a link to the full Install section. Do not duplicate the full install table at the top.
- Add a `CHANGELOG.md` with a single `## 0.1.0` entry listing what exists today (Plan/Implement/Validate, Review, parallel agents, reviewer, terminal, history). Keep it short. Future releases add entries at the top, never rewrite history.
- Add a short `CONTRIBUTING.md`: how to run the app in dev (`npm run dev`), how to run tests (`npm test`, `npm run test:e2e`), the OpenSpec change workflow (create `openspec/changes/<name>/` first), and that PRs need `typecheck` + `test` + `lint` green. Do not write a code of conduct in v1 unless the owner asks for it.

### 8.5 Screenshots and demo

- Add `docs/screenshots/` with PNG screenshots, taken from the real app running against a small demo repo (not a mockup, not a Figma image):
  - `01-overview.png` — Overview tab with a repo, a change, and a pending review.
  - `02-plan.png` — Plan tab with a proposal.
  - `03-implement.png` — Implement tab mid-run, with tasks and live log.
  - `04-review.png` — Review tab with a diff and Accept / Reject buttons.
  - `05-history.png` — History tab with cost totals.
  - Keep each screenshot under 500 KB (resize/compress, do not commit 4K screenshots). Use the app's default light theme for consistency, unless the dark theme is the one you screenshot — pick one theme and use it for all five.
- Embed at least the Implement screenshot at the top of README (8.4) and link the other four in a "Screenshots" section near the bottom, with one-line captions. Do not embed all five at the top — the README becomes too long to scan.
- Demo GIF/video (optional in v1, do it if it is cheap): a 30–60 second screen recording of Plan → Implement → Review, saved as `docs/demo.gif` (under 5 MB) or linked as a YouTube / GitHub video link. If the GIF is larger than 5 MB, link the video instead of committing it. Do not block this section on the video — screenshots are the requirement, video is a bonus.
- How to take the screenshots (for Claude / the owner, so they can be retaken after UI changes): start the app with `npm run dev`, open `http://127.0.0.1:5173`, use a temp repo with one small change, run one fake/small task so the screens have real data, screenshot at 1280×800, crop the browser chrome. Write these steps in `docs/screenshots/README.md` (short, 10 lines max).

### 8.6 Tests / checks to add

- No Vitest tests for this section. Add a CI step (in the workflow from Section 4.5) that checks:
  - `test -f LICENSE`
  - `test -f docs/screenshots/01-overview.png` (and the other four)
  - README contains the CI badge link and the Implement screenshot link (a simple `grep` step is enough).
- Manual check: open the GitHub repo page in a private browser window (logged out) and confirm the top of the README renders, the screenshot loads, and the LICENSE link works. Note the result in the change's `tasks.md`.

### 8.7 Non-goals for this section

- No npm publish, no binary release, no Docker image. No website, no docs site. No changing the app UI to look better in screenshots — screenshot the app as it is, do not restyle it for the screenshot.

---

## 9. Publish to npm — install and run with `npx ralph-gui` without cloning the repo

### 9.1 Current state (verified in code)

- `package.json` (v0.1.0): `"name": "ralph-gui"`, `"version": "0.1.0"`, `"type": "module"`, `"license": "MIT"`, `"bin": { "ralph-gui": "dist/bin/ralph-gui.js" }`, `"files": ["dist"]`, `"engines": { "node": ">=20" }`, `"scripts": { "dev", "build": "tsc -p tsconfig.build.json && vite build web", "typecheck", "test": "vitest run", "lint": "eslint ." }`. No `repository`, `homepage`, `bugs`, `author`, `keywords`, or `prepublishOnly`. No `LICENSE` file in the repo root (see Section 8.3 — do that first).
- `bin/ralph-gui.ts`: starts with `#!/usr/bin/env node` and calls `main(process.argv.slice(2))` from `../src/cli.js`. The shebang is correct for an npm bin. No other change needed to this file.
- `src/cli.ts`: `parseCliArgs()` handles `repoPath`, `--port <n>` / `--port=<n>`, `--no-open`, `--help` / `-h`. It has no `--version` / `-v` flag. Unknown options throw `CliError` with `USAGE`. `main()` calls `openWorkspace()`, then `checkClaudeAvailable()` (fails with a clear error if Claude Code is not on PATH), then serves the app on `127.0.0.1`.
- `src/cli.ts` `defaultStaticDir()`: looks for `dist/web/index.html` next to the compiled CLI (`dist/src/cli.js` → `../web` and `../dist/web`). When published, `files: ["dist"]` includes `dist/web` only if `npm run build` ran before publish. If `dist/` is not built, the server starts but serves "UI not built. Run `npm run build` first."
- Dependencies: `"@hono/node-server"`, `"hono"` only. Optional: `"@lydell/node-pty"`. Dev: React, Vite, Vitest, TypeScript, ESLint, etc. No dependency on Claude Code as an npm package — Claude Code is an external CLI the user must install separately. That is correct, do not try to bundle it.
- No `.github/` directory, no publish workflow, no `NPM_TOKEN` secret configured (cannot be verified from the repo — the owner must add it, see 9.5).

### 9.2 Goal

After this section, anyone on any machine with Node 20+ and Claude Code installed can run, without cloning the repo:

```bash
npx ralph-gui /path/to/my-repo
npx ralph-gui@latest /path/to/my-repo
```

And frequent users can install it globally:

```bash
npm install -g ralph-gui
ralph-gui /path/to/my-repo
```

Publishing must be automated (tag → CI → npm), versioned with semver, and impossible to do with a broken build.

### 9.3 Package metadata — fix `package.json` first

Edit `package.json` to add (keep every existing field, do not remove `bin`, `files`, `engines`, or `type`):

```json
{
  "name": "ralph-gui",
  "version": "0.1.0",
  "description": "Local web app for the OpenSpec + Ralph workflow (Plan → Implement → Validate) driven by the Claude Code CLI",
  "repository": { "type": "git", "url": "https://github.com/MustafaDamisi/ralph-gui" },
  "homepage": "https://github.com/MustafaDamisi/ralph-gui#readme",
  "bugs": { "url": "https://github.com/MustafaDamisi/ralph-gui/issues" },
  "author": "Mustafa Damisi",
  "license": "MIT",
  "keywords": ["claude-code", "ralph", "openspec", "ai-coding", "agent", "coding-agent"],
  "scripts": {
    "prepublishOnly": "npm run typecheck && npm test && npm run lint && npm run build"
  }
}
```

Rules:
- `prepublishOnly` must run typecheck, tests, lint, and build. If any of them fails, `npm publish` must fail. Do not use `prepublish` (deprecated, runs on local install too) — use `prepublishOnly` only.
- Do not add `preferGlobal` (deprecated) or `postinstall` (do not run a build or download anything on install — the published tarball must already contain `dist/`).
- Keep `"files": ["dist"]`. Do not add `src/`, `web/`, `tests/`, or `openspec/` to the published package. The `LICENSE` and `README.md` are included by npm automatically — do not list them in `files`.
- Name check (owner must do this before the first publish, Claude must document the result in the change proposal):
  ```bash
  npm view ralph-gui
  ```
  - `404` = name is free, keep `"name": "ralph-gui"`.
  - If it exists and is not the owner's package, change the name to the scoped name `"@mustafadamisi/ralph-gui"` in `package.json`, and change every usage example in README to `npx @mustafadamisi/ralph-gui`. For a scoped package the first publish must be `npm publish --access public` (see 9.5). Do not guess — run `npm view` and record the output.

### 9.4 `--version` flag — add to the CLI

- Add `--version` / `-v` to `parseCliArgs()` in `src/cli.ts`. It must print only the version (e.g. `0.1.0`) and exit with code `0`, without opening a workspace, checking Claude, or starting a server.
- How to get the version: read `package.json` at runtime. From the compiled file `dist/src/cli.js`, the package root is two levels up (`../../package.json`). From source (`src/cli.ts` run via `tsx`), it is one level up (`../package.json`). Implement a small helper that tries both candidate paths relative to `import.meta.url` (use `fileURLToPath` + `path.resolve`, same pattern as `defaultStaticDir()` in the same file), parses the JSON, and returns `pkg.version` as a string. If neither file is found or parsing fails, return `"unknown"` — never throw on `--version`.
- Add the flag to `USAGE` in `cli.ts`:
  ```
  Usage: ralph-gui [repoPath] [--port <n>] [--no-open] [--version]
  ```
- Behaviour: `--version` wins over other args (e.g. `ralph-gui /some/repo --version` prints the version and exits, it does not start the server). `--help` behaviour stays as today.
- Tests: extend `tests/server/cli.test.ts` (or create it if it does not exist — check first) with: `--version` returns the version from `package.json`, `-v` does the same, `--version` with an extra repo arg still exits 0 without starting a server, and an unknown flag still errors with `USAGE`.

### 9.5 Publish workflow — automate it, never publish by hand after v0.1.0

Create `.github/workflows/publish.yml` (new file, do not put it in the CI workflow from Section 4.5 — keep CI and publish separate):

```yaml
name: Publish to npm
on:
  push:
    tags:
      - "v*.*.*"
jobs:
  publish:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write # for npm provenance, if enabled — see note below
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          registry-url: https://registry.npmjs.org
          cache: npm
      - run: npm ci
      - run: npm run typecheck
      - run: npm run lint
      - run: npm test
      - run: npm run build
      - run: npm pack --dry-run
      - run: npm publish --provenance --access public
        env:
          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}
```

Notes for the implementer (and the owner):
- The tag must match the version in `package.json`: tag `v0.1.1` publishes version `0.1.1`. Add a CI check that fails if they differ (a one-line step: `test "v$(node -p "require('./package.json').version")" = "${{ github.ref_name }}"`). If they differ, the workflow fails before publish — never publish a tag that does not match `package.json`.
- `NPM_TOKEN` is a secret the owner must create: npm website → Access Tokens → Granular Access Token (or Classic, Automation type) with Read and Write on the `ralph-gui` package only, then GitHub repo → Settings → Secrets and variables → Actions → New repository secret → name `NPM_TOKEN`. Claude cannot create this token — document the steps in the change proposal and stop there. Do not put a token in any file, log, or commit.
- `--provenance` requires npm to support it for the account (it does for public packages on npmjs.org). If provenance fails on the first run, remove `--provenance` and note why in the workflow file comment — do not block the first publish on provenance.
- For a scoped package (`@mustafadamisi/ralph-gui`), `--access public` is required on every publish, not just the first. Keep it in the workflow.
- Release flow for the owner (document this in README, short version):
  ```bash
  npm version patch   # or: npm version minor
  git push --follow-tags
  # → the tag triggers the workflow, which publishes to npm
  ```
  `npm version` updates `package.json` + `package-lock.json`, creates a commit and a tag. Never edit the version by hand and never publish from a laptop after this workflow exists.

### 9.6 Verify before the first real publish — `npm pack --dry-run` and a local install test

Do these in order, and record the output in the change proposal. Do not skip them.

1. **Dry-run pack (no upload):**
   ```bash
   npm run build
   npm pack --dry-run
   ```
   Check the file list: it must contain `dist/bin/ralph-gui.js`, `dist/src/cli.js` (and other compiled `dist/src/**`), `dist/web/index.html` + `dist/web/assets/**`, `package.json`, `README.md`, `LICENSE`. It must **not** contain `src/`, `web/src/`, `tests/`, `node_modules/`, `.git/`, or `.ralph/`. If `dist/web` is missing, the build step in 9.3 is wrong — fix it, do not publish.
2. **Local tarball install test (no registry):**
   ```bash
   npm pack
   mkdir /tmp/ralph-test && cd /tmp/ralph-test
   npm install -g ./ralph-gui-0.1.0.tgz
   ralph-gui --version
   ralph-gui --help
   ```
   Both must work and print the expected output. Then run it against a temp repo (not the ralph-gui repo itself):
   ```bash
   mkdir /tmp/demo-repo && cd /tmp/demo-repo && git init -q && echo "# demo" > README.md
   ralph-gui --no-open --port 4321 /tmp/demo-repo
   # → in another terminal: curl http://127.0.0.1:4321/api/health (or /api/workspace if /api/health does not exist yet — see Section 4.6)
   # → stop the server with Ctrl+C, uninstall: npm uninstall -g ralph-gui
   ```
   If the UI does not load (`UI not built`), the `dist/web` check in step 1 failed — fix it before publishing.
3. **First real publish (owner only, after steps 1–2 pass):**
   ```bash
   npm login
   npm publish --dry-run   # one more check, no upload
   npm publish
   ```
   Then verify from a clean machine / clean directory:
   ```bash
   npx ralph-gui@latest --version
   npx ralph-gui@latest --help
   ```

### 9.7 README — update the install instructions

Replace the "Install and run" section in `README.md` with the npx-first version, keeping the existing options table (`--port`, `--no-open`) and adding `--version`:

```markdown
## Install and run

No clone needed. Requires Node.js 20+ and Claude Code installed and logged in (`claude --version` must work).

```bash
npx ralph-gui <path-to-repo>
```

Or install it globally once:

```bash
npm install -g ralph-gui
ralph-gui <path-to-repo>
```

Options: … (keep the existing table, add `--version`)
```

- Keep the "Development" section (`npm run dev`, `npm test`, etc.) for contributors — it is a different audience from the install section. Do not delete it.
- Add a Prerequisites block at the top of the Install section (Node 20+, Claude Code, Git) — `npx` does not install them, and the CLI already fails clearly if Claude is missing (`checkClaudeAvailable()` in `cli.ts`), so the README must say so before the user runs the command.

### 9.8 Config for `npx` users — what changes, what does not

- **No change:** per-repo config stays `<repo>/.ralph/config.json` (model, budget, validators, reviewer). Per-user data stays `~/.ralph-gui/recent.json` and `~/.ralph-gui/worktrees/`, with the existing `RALPH_GUI_HOME` env var to move it. `npx` runs the same code, so the same paths work.
- **Add (small):** support `RALPH_GUI_PORT` env var as a fallback for `--port` (read it in `parseCliArgs()` / `main()` in `cli.ts` if `--port` is not given). Document it in README next to `--port`. Do not add any other env vars in this section.
- **Do not do:** do not bundle a global config file in the npm package, do not write config into the installed package directory (it is read-only on many systems), do not auto-update on startup (npx already fetches `@latest` when the user asks for it — a self-update check would surprise users and needs a separate design).

### 9.9 Tests to add

- `tests/server/cli.test.ts`: extend — `--version` / `-v` prints the `package.json` version and exits 0, `--version` wins over a repo arg, `--help` still works, unknown flag still errors.
- CI (Section 4.5 workflow): add a step `npm pack --dry-run` after `npm run build` and fail if `dist/web/index.html` is not in the pack list. A one-line `grep` on the pack output is enough.
- Publish workflow: no Vitest test for the YAML itself. The manual check in 9.6 (dry-run + local tarball install) is the test for this section — record it in the change's `tasks.md`.
- Existing tests in `tests/server/app.test.ts`, `tests/server/cli.test.ts`, `tests/smoke.test.ts` must stay green. `prepublishOnly` must not break `npm test` (it runs `npm test` itself — make sure it does not recurse).

### 9.10 Non-goals for this section

- No standalone binary (Node SEA / `pkg` / Bun `--compile`), no Docker image, no Homebrew / Scoop / winget formula. Those are follow-ups after npm works — a binary still needs Claude Code installed, and `node-pty` (optional native module) breaks in a single binary. Document this decision in the change proposal so it is not re-litigated.
- No auto-update, no `checkForUpdate()` on startup, no telemetry about installs.
- No changing the server port default (4317), no changing the `127.0.0.1`-only binding.

---

## 10. Model selection — by user preference, never hardcoded

### 10.1 Hard rule — read this first, it overrides Sections 6.2, 6.3, and 5.4 where they conflict

**No model is hardcoded to a role in code. No role defaults to Haiku, Sonnet, or Opus in code.**

The owner said on 2026-12-02: "I don't want it to be hardcoded, I want it by user preference."

That means:
- Do **not** write `planModel = "haiku"`, `implementModel = "sonnet"`, `reviewerModel = "haiku"`, `commitModel = "haiku"` as defaults in `config.ts`, `runner.ts`, `reviewer.ts`, or `runs.ts`.
- Do **not** write an Auto routing rule that hardcodes Haiku for small tasks and Sonnet for normal tasks and Opus for hard tasks.
- The dropdown options (`opus`, `sonnet`, `haiku`, `custom`) may stay as *choices* the user can pick from — that is a list of available aliases, not an assignment. The assignment itself must always come from the user.
- If the user has not set a preference for a role, the fallback is **Claude Code default** (`model: undefined`, passed as no `--model` flag), not a hardcoded model. That is the current behaviour in `DEFAULT_CONFIG` (`model: undefined`) — keep it.
- Where Sections 6.2 / 6.3 / 5.4 say "reviewer defaults to Haiku" or "small tasks use Haiku", treat those as *examples of what a user could choose*, not as code to write. The code in this section replaces those defaults.

If a test asserts a specific model for a role without the user setting it, that test is wrong — rewrite it to assert the user-preference flow instead.

### 10.2 Current state (verified in code)

- `web/src/components/ModelPicker.tsx` — presets `['default', 'opus', 'sonnet', 'haiku', 'custom']`, `modelOf(choice)` returns `undefined` for `default`, the preset name for opus/sonnet/haiku, or the trimmed custom string. Choice is stored in `localStorage` under **one shared key** per repo: `ralph.model.<root>`. `useModelChoice(root)` is called separately by Plan, Implement, and Review screens, but they all read/write the same key — changing the model on Plan changes it on Implement too.
- `web/src/screens/SettingsScreen.tsx` — `model` and `reviewerModel` are free-text inputs, placeholders `(Claude Code default)` and `(same as the run)`. No dropdown, no validation in the UI, no cost/speed hint. Custom placeholder in `ModelPicker.tsx` is `e.g. claude-opus-5-5`.
- `src/core/config.ts` — `RalphConfig.model?: string`, `reviewerModel?: string`. `DEFAULT_CONFIG.model` is `undefined`. `isValidModelId()` only checks format (`/^[A-Za-z0-9._:[\]-]+$/`, max 100 chars), not whether the model exists. No `planModel`, `implementModel`, or `commitModel` field. `CONFIG_KEYS` lists `model` and `reviewerModel` only.
- `src/core/runner.ts` — `model = options.model ?? config.model`, passed as `--model` via `buildClaudeArgs()` in `claude.ts`. Same model for every task in a run, for every attempt. No per-task model, no escalation.
- `src/core/reviewer.ts` — `buildReviewerArgs(prompt, { model, maxBudgetUsd })`, model is `config.reviewerModel ?? runModel` in `runner.ts` (`runReviewer()`). If the user never sets `reviewerModel`, the reviewer runs on the same (possibly expensive) model as Implement.
- `src/core/runs.ts` — `PlanRun` uses `options.model ?? config.model`. No separate plan model.
- History (`src/core/history.ts`, `HistoryScreen.tsx`) shows the model name per run, but no cost per model and no token breakdown.

### 10.3 Goal

The user sets their own model preference once per role, per repo, and the app respects it everywhere. The app never invents a preference for them. Auto routing, if the user turns it on, uses *their* cheap / balanced / strong models — which they also set — not hardcoded ones.

### 10.4 Design — user preference is the source of truth

#### 10.4.1 Config — one preference per role, all optional

Add to `RalphConfig` in `src/core/config.ts` (all optional, all `undefined` by default):

```ts
export interface RalphConfig {
  // … existing fields …
  model?: string;          // kept for backward compatibility: the Implement default. See 10.4.4.
  planModel?: string;      // Plan runs. Undefined = Claude Code default.
  implementModel?: string; // Implement runs. Undefined = config.model ?? Claude Code default.
  reviewerModel?: string;  // Reviewer runs. Undefined = see 10.4.3.
  commitModel?: string;    // AI Commit preview (Section 5). Undefined = Claude Code default.
  cheapModel?: string;     // User's cheap model, for Auto routing. Undefined = Auto is off / falls back.
  balancedModel?: string;  // User's balanced model, for Auto routing.
  strongModel?: string;    // User's strong model, for Auto routing.
}
```

- Add all seven new keys to `CONFIG_KEYS` in `config.ts` and validate each with the existing `isValidModelId()` — same format rule, no existence check in config loading (see 10.4.6 for where existence is checked).
- `writeConfig()` must accept them and write only values that differ from defaults (same as Settings does today — `undefined` means "not set", it is not written to `.ralph/config.json`).
- `DEFAULT_CONFIG` must **not** set any of these to `"haiku"`, `"sonnet"`, or `"opus"`. Leave them `undefined`.

#### 10.4.2 Settings screen — the user sets their preferences here

Replace the two free-text model inputs in `web/src/screens/SettingsScreen.tsx` with dropdowns, one per role, plus a separate "Auto routing" group. Every dropdown has the same options:

`Claude Code default` (= undefined, shown first) · `Auto` (only where it makes sense, see below) · `Opus` · `Sonnet` · `Haiku` · `Custom…` (shows a text input when selected)

Fields in Settings, in this order:
1. **Plan model** — dropdown, no Auto option. Default: Claude Code default.
2. **Implement model** — dropdown, Auto option allowed. Default: Claude Code default.
3. **Reviewer model** — dropdown, no Auto option. Default: "Same as Implement" (a distinct option, not a hardcoded model — see 10.4.3).
4. **AI Commit model** — dropdown, no Auto option. Default: Claude Code default.
5. **Auto routing — my models** (only shown / only used when Implement model is set to Auto):
   - **Cheap model** — dropdown, default: Claude Code default (meaning: Auto has no cheap tier, use Implement default for small tasks).
   - **Balanced model** — dropdown, default: Claude Code default.
   - **Strong model** — dropdown, default: Claude Code default.
   - A short hint under the group, in plain words: "Auto picks from the three models above. Set them to the models you want to pay for. If you leave one empty, Auto skips that tier."

- The Settings form must use the same `ModelPicker` component as the run screens (extend it, do not duplicate a second dropdown). If `ModelPicker` cannot be reused in a form, extract a shared `ModelSelect` from it first and use it in both places.
- Custom model input: keep it, but validate on save (same `isValidModelId` rule, surfaced in the UI before the server rejects it) and update the placeholder from `e.g. claude-opus-5-5` to `e.g. claude-sonnet-4-5` only if that is a real current model id at implementation time — otherwise use a generic placeholder `e.g. claude-sonnet-4-5` only after checking it, or just `Model id, e.g. opus`. Do not invent a model id.

#### 10.4.3 Resolution order — how the app picks a model for a run

Write one function, `resolveModel(role, { config, runOverride })`, in `src/core/config.ts` (or a new `src/core/models.ts` — pick one, document it, and use it everywhere; do not copy the resolution logic into `runner.ts`, `runs.ts`, and `reviewer.ts` separately). Resolution order, per role:

- **Plan:** run override (per-run picker, see 10.4.5) → `config.planModel` → Claude Code default (`undefined`).
- **Implement:** run override → `config.implementModel` → `config.model` (backward compat) → Claude Code default.
- **Reviewer:** `config.reviewerModel` if set → "Same as Implement" (the default) = the resolved Implement model for this run → Claude Code default. Never a hardcoded model.
- **AI Commit (Section 5):** run override (dialog picker) → `config.commitModel` → Claude Code default. Section 5.4 said "Haiku by default" — that is replaced by this rule. The Commit dialog must show the resolved model and let the user change it for that preview only.
- **Auto (Implement only):** if Implement model is set to `Auto`, resolve per task from the user's tiers (10.4.4). If any tier the task needs is unset, fall back to the next tier that is set, and if none is set, fall back to Claude Code default. Never fall back to a hardcoded model.

#### 10.4.4 Auto routing — user-defined tiers, not hardcoded models

Auto is opt-in (user sets Implement model to `Auto` in Settings or in the per-run picker). When Auto is on:

- The runner picks, per task, from the user's three tiers:
  - **Cheap tier** (`config.cheapModel`): tasks the user would call small — in v1, use the existing `Files:` hint: ≤ 2 files and no keyword like "refactor", "migration", "architecture", "auth", "payment" in the title/body. The keyword list is a heuristic for *size*, not a model assignment — document it as such.
  - **Balanced tier** (`config.balancedModel`): all other tasks.
  - **Strong tier** (`config.strongModel`): only on retry after a task is `blocked`, or on Retry with note from Review when the user ticks "Use strong model" in the retry dialog (see below).
- If the user has not set a tier, Auto skips it (see 10.4.3). Example: user sets only Cheap = Haiku and Balanced = Sonnet, leaves Strong empty → blocked-task retry uses Balanced, not Opus, and the UI says so.
- The per-task model must be recorded: add `model` to every `attempt_finished` event (not just `run_started`) in `src/core/events.ts`, so History (Section 2) can show cost per model and prove Auto saved money with *the user's* models.
- Retry dialog (`ReviewScreen.tsx`): add a checkbox "Use my strong model for this retry" (label must say "my strong model", and show which model that is, e.g. `(Opus)` if the user set it, or disabled with "Set a strong model in Settings to use this" if they have not). Do not label it "Use Opus".

#### 10.4.5 Per-run picker — separate choice per role, not one shared choice

Fix the shared-key bug in `ModelPicker.tsx`:
- Change the `localStorage` key from `ralph.model.<root>` to one key per role: `ralph.model.plan.<root>`, `ralph.model.implement.<root>`, `ralph.model.review.<root>` (retry), and `ralph.model.commit.<root>` (Commit dialog).
- `useModelChoice(root)` must take a role parameter: `useModelChoice(root, role)`. Update Plan, Implement, and Review screens to pass their role. Changing the model on Plan must not change it on Implement.
- The per-run picker overrides the Settings preference for that run only (see 10.4.3). It does not write to `.ralph/config.json`. It is remembered per repo in `localStorage` as today, per role.
- Add a hint under the picker showing the resolved model and where it came from, e.g. `Using Sonnet (your Implement preference)` or `Using Claude Code default (no preference set)` or `Using Auto: Haiku for this task (your cheap model)`. The hint must never claim a model the user did not set.

#### 10.4.6 Validation and fallback — check early, fail clearly, never silently switch models

- On Settings save, validate every model field with `isValidModelId()` and show the error in the UI before calling the server (the server already validates on load — keep that as the second check).
- Add a "Check models" action in Settings (small, optional in v1 — do it if it is cheap): it runs `claude --model <id> --version` (or the equivalent lightweight check the CLI supports) for each set model and shows OK / "not available" next to it. Do not run a full Claude call for this check. If the CLI has no such check, document that and skip this item — do not invent a CLI flag.
- If a run starts with a model Claude rejects (exit error / `isError` on the first attempt), the run must fail with a clear message naming the model and saying where it came from ("Implement model from Settings" / "per-run picker" / "your cheap model (Auto)"), and suggest checking Settings. Do **not** silently fall back to a different model — a silent fallback spends money on a model the user did not choose and hides a typo.

### 10.5 API changes

- `GET /api/config` (`configBody()` in `app.ts`): return the new fields in `values` / `effective` / `defaults` (same shape as existing model fields). Add `resolvedModels` to the response: `{ plan: string | null, implement: string | null, reviewer: string | null, commit: string | null }` where `null` means Claude Code default. The UI uses this for the hint in 10.4.5.
- `POST /api/plan`, `POST /api/runs`, `POST /api/reviews/:id/tasks/:taskId/retry`: the existing `model` field stays as the per-run override. Add an optional `modelRole` / `auto` handling only if the server needs it to resolve Auto per task — prefer resolving Auto in the runner (`runner.ts`), not in the API layer. Document where Auto is resolved.
- `POST /api/git/commit/preview` (Section 5): accept an optional `model` override, resolve it via 10.4.3, and return the resolved model in the response so the dialog can show it.
- Update `web/src/api.ts`: extend `ConfigValues` / `ConfigInfo` with the new fields, and `ModelChoice` handling per role.

### 10.6 Tests to add

- `tests/core/models.test.ts` (new): resolution order for each role (override wins, then role preference, then `config.model` for Implement, then `undefined`); reviewer "Same as Implement" resolves to the Implement model; Auto with only Cheap + Balanced set never returns a hardcoded Strong model; Auto with no tiers set returns Claude Code default; invalid model id is rejected.
- `tests/core/config.test.ts`: extend — new keys are accepted by `writeConfig()`, unknown model keys are still rejected, `DEFAULT_CONFIG` has all new model fields `undefined` (assert this explicitly — this is the test that enforces "no hardcoded defaults").
- `tests/ui/model-picker.test.tsx` (new) or extend `tests/ui/plan.test.tsx` / `implement.test.tsx`: Plan and Implement pickers use different `localStorage` keys, changing one does not change the other; Settings shows a dropdown per role (not a free-text input); the hint shows where the resolved model came from.
- `tests/server/config-api.test.ts` (new) or extend `tests/server/app.test.ts`: `GET /api/config` returns `resolvedModels`, saving a `planModel` is accepted, saving an invalid model is `400`.
- Existing tests that assert a specific model (e.g. reviewer uses the run model) must be updated to the new resolution order and noted in the change proposal — do not leave a test asserting the old hardcoded behaviour.

### 10.7 Non-goals for this section

- No model discovery from the Claude API, no listing all available models from the server, no pricing table in the app (prices change — link to Claude pricing in README if needed, do not hardcode prices). No per-task manual model picker in the task list (per-run picker + Auto is enough in v1). No changing the aliases `opus` / `sonnet` / `haiku` — they stay as user choices.
