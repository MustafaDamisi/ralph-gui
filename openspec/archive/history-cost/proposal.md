# Proposal: history-cost

Source: `ralph-gui-improvement-notes.md` Section 2 (roadmap priority 5). See `openspec/roadmap.md`. Builds on `pause-resume` (deleting a run also deletes its `.state.json`).

## Why
History can't answer basic questions: which task cost the most, which model is cheapest per completed task, why a run failed, what this change cost in total, or what happened last month. `parseStreamLine` keeps only `total_cost_usd`; tokens are dropped (verified in `claude.ts`). `GET /api/history` has no filters, and the History screen is a plain table.

This is also what proves (or disproves) the savings from `token-quick-wins` and `token-context-pruning`.

## What
1. **Token capture:**
   - Read `usage.input_tokens`, `usage.output_tokens`, `usage.cache_read_input_tokens` and `usage.cache_creation_input_tokens` from the `result` line when present, and add them, plus `model`, to `attempt_finished` and `review_result`.
   - Absent fields stay absent (never written as 0). A manual task confirms the field names against the installed CLI and records what arrives.
2. **Richer summaries, built from events already in the log** (nothing is re-run):
   - `tasksBreakdown` per task: status, attempts, cost, duration, tokens.
   - Run-level `inputTokens`/`outputTokens` and `validatorFailures`.
   - Existing fields unchanged.
3. **Server-side filtering:**
   - `GET /api/history` gains `change`, `kind`, `status`, `model`, `from`/`to` (inclusive ISO dates), `q` (change, run id, task titles), `sort` (`startedAt|cost|duration` plus `asc|desc`), `limit` (default 50, max 200) and `offset`, returning `{ runs, totals, totalCount }`.
   - Cheap path: a first pass reads only the first and last lines of each log; full parsing happens only for the runs being returned.
4. **Export:** `GET /api/history/export?format=csv|json&<filters>` (CSV has one row per task).
5. **Stats:** `GET /api/history/stats` (success rate, average cost per completed task, average duration, totals, by model, by change, by status).
6. **Delete:** `DELETE /api/runs/:id` (log and state file only, after a UI confirm; never branches, sessions or source).
7. **UI:**
   - Search and filters (persisted in `localStorage` per repo; chosen over the URL because the app has no router), sortable columns, pagination ("Showing X–Y of Z").
   - A stats strip with no chart library, a run detail panel (task breakdown, validator failures, reviewer verdicts, tokens), Export and Delete.
   - Separate empty states for "no runs yet" and "no runs match", and a "This change" total when a change filter is active.
   - A "truncated" notice where validator output was cut.

## Non-goals
No chart library, analytics or telemetry; no forecasting beyond a simple "at this rate" hint. Pruning old logs is part of `testing-reliability` (explicit user action only).

## Risks
- **Token field names differ between CLI versions.** Mitigation: parse defensively, store only what arrives, and verify manually against the installed CLI.
- **Performance with hundreds of logs.** Mitigation: the first/last-line pass, plus a test with 200 generated runs that must answer within 1 s.

## Implementation notes
- Token fields on events are `inputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens` (from `usage.input_tokens` etc.); `attempt_finished` and `review_result` also carry the `model` taken from the call's `--model` argument.
- `GET /api/history` also returns `matchCostUsd` (the summed cost of every matching run), used for the "This change" total. The today / 7 days / all time totals always cover all runs.
- The cheap pass reads every log (in parallel) but parses only its first and last line; logs that don't end with `run_finished` / `run_paused` / `run_interrupted` (an active or cut-off run) are summarized fully. Full summaries are built for the returned page, for `q` matches on task titles, for stats and for export.
- `defaultExec` now starts cut validator output with `…(output truncated)`; the run detail shows "Output truncated" for it (and for the older `...(truncated)` prompt marker).
- `readHistory` (used by Overview) is unchanged apart from the new summary fields.
- The fixture is `tests/fixtures/history-run.jsonl` (3 tasks, sonnet for the implementer and haiku for the reviewer, one truncated validator output).
