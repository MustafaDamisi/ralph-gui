# Tasks: history-cost

Start after `pause-resume` is archived. Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Tests never spawn the real `claude` and never use the network.

## 1. Data
- [x] 1.1 Token capture
  - **Implementation:** `parseStreamLine` reads the `usage.*` numbers; `ClaudeResult` and the `result` event carry them; the runner adds the token fields and `model` to `attempt_finished` (and the reviewer's model and tokens to `review_result`).
  - **Files:** src/core/claude.ts, src/core/events.ts, src/core/runner.ts, tests/core/claude.test.ts
  - **Test plan:** *Tokens present*, *Tokens absent*, and unknown result fields are ignored.
- [x] 1.2 Shared fixture and the task breakdown
  - **Implementation:** `tests/fixtures/history-run.jsonl` (3 tasks, 2 models, a reviewer verdict, one truncated validator output); `summarize` builds `tasksBreakdown`, the token sums and `validatorFailures`.
  - **Files:** src/core/history.ts, tests/fixtures/history-run.jsonl, tests/core/history.test.ts
  - **After:** 1.1
  - **Test plan:** *Breakdown from the shared fixture*; existing history tests stay green.

## 2. Query, stats, export, delete
- [x] 2.1 `queryHistory`, `historyStats`, CSV/JSON export, `deleteRun`
  - **Implementation:** a first pass reads the first and last line of each log for the cheap filters (`change`, `kind`, `status`, `model`, dates); full parse only for matches that need `q`, and for the returned page. RFC 4180 quoting.
  - **Files:** src/core/history.ts, tests/core/history.test.ts
  - **After:** 1.2
  - **Test plan:** *Filter, sort, page*, *Fast enough* (200 generated logs, < 1 s), *CSV rows* and *Delete only run files*.

## 3. Server
- [x] 3.1 Endpoints
  - **Implementation:** parameter parsing and validation for `/api/history`, plus `/api/history/export`, `/api/history/stats` and `DELETE /api/runs/:id`.
  - **Files:** src/server/app.ts, tests/server/history-api.test.ts
  - **After:** 2.1
  - **Test plan:** `tests/server/history-api.test.ts`: *Validation*, *Export download*, delete 404/409, and the no-parameter call staying compatible.

## 4. UI
- [x] 4.1 History search, stats, detail, export, delete
  - **Implementation:** `HistoryScreen.tsx` gets the filters (`localStorage` key `ralph.history.<root>`), sortable headers, pagination, the stats strip, a detail panel (`RunDetail.tsx`), Export (a download link) and Delete (confirm); `api.ts` gets `getHistory(params)`, `getHistoryStats`, `exportHistoryUrl` and `deleteRun`.
  - **Files:** web/src/screens/HistoryScreen.tsx, web/src/components/RunDetail.tsx, web/src/api.ts, web/src/styles.css, tests/ui/history.test.tsx
  - **After:** 3.1
  - **Test plan:** `tests/ui/history.test.tsx`: *Filters call the API*, *Detail shows the breakdown* and *Empty states*; existing History tests stay green.

## 5. Docs and final check
- [x] 5.1 README and full gate
  - **Implementation:** README History section (filters, export, stats, tokens when available) and the endpoints table.
  - **Files:** README.md
  - **Test plan:** the full gate exits 0, and every scenario in this change maps to a passing test.

## 6. Manual (non-gating)
- [x] 6.1 Verify token fields against the installed CLI
  - **Status:** marked done at the owner's request (2026-12-03); not checked against the real CLI. If the field names differ, History simply shows no token counts.
  - **Implementation:** run one tiny real implement task, then inspect the `result` line (enable a raw debug dump of one line, or read the CLI's stream with a one-off script).
  - **Files:** openspec/changes/history-cost/tasks.md
  - **Test plan:** record here which `usage` fields arrived and their names; if they differ, fix the parser and its tests before archiving.
