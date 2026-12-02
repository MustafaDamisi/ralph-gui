# Tasks: add-reviewer-agent

Start only after `add-quick-actions` is archived. Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Tests never spawn the real `claude` and never use the network.

## 1. Plumbing
- [x] 1.1 Result text and config keys
  - **Implementation:**
    - Capture the `result` text in `startClaude` and add `text?` to `ClaudeResult`.
    - Add `reviewer`/`reviewerModel` to `RalphConfig`, `DEFAULT_CONFIG`, `CONFIG_KEYS` and `mergeConfig` (the model is validated with `isValidModelId` from `add-quick-actions`).
    - Add a `review_result` event type to `events.ts`, and `review?` to `ReviewTask` in `review.ts`.
  - **Test plan:** `tests/core/claude.test.ts` covers *Text returned*; `tests/core/config.test.ts` covers *Defaults and validation*.

## 2. Reviewer module
- [x] 2.1 `src/core/reviewer.ts`
  - **Implementation:** `buildReviewerPrompt`, `buildReviewerArgs` and `parseVerdict` (plus `blocks(verdict)`, which is true for `changes_requested` with a high/medium finding). The prompt ends with the exact JSON schema and an example.
  - **Test plan:** `tests/core/reviewer.test.ts` covers *Read-only reviewer*, *Long diff truncated*, *Fenced verdict* and *Garbage*, plus `blocks()` for each verdict/severity combination.

## 3. Runner gate
- [x] 3.1 Reviewer gate in `ImplementRun`
  - **Implementation:** after the validators pass, and only when `reviewer !== 'off'` and branch isolation is active: budget check, then stage + `git diff --cached <lastGood>` (new `stageAll()`/`stagedDiff(base)` helpers in `git.ts`), then the reviewer via `deps.spawnClaude` with `buildReviewerArgs`, then cost, then `review_result`. In blocking mode a blocking verdict becomes a failure whose `previousFailure` carries a `Reviewer findings` entry; prompts render it under `## Reviewer findings`. Store `review` on the session entry when committing. Warn once per run when skipped.
  - **Test plan:** `tests/core/reviewer-gate.test.ts` (real git temp repos, with a fake Claude that tells implementer calls and reviewer calls apart by their `--allowedTools`) covers *Blocking reviewer causes a retry*, *Advisory never blocks*, *Low findings and inconclusive do not block*, *Reviewer cost counts toward the budget* and *Skipped without branch isolation*.

## 4. UI
- [x] 4.1 Settings, log line and Review findings
  - **Implementation:**
    - Settings: "Reviewer" select and "Reviewer model" field (sent only when they differ from the defaults).
    - `reduceRunEvent` handles `review_result` and formats the log line.
    - `ReviewScreen` renders `task.review.findings`.
  - **Test plan:** `tests/ui/reviewer.test.tsx` covers *Findings in the Review tab* and *Review line in the log*, plus a Settings test that picking "Blocking" saves `{"reviewer":"blocking"}`.

## 5. Docs and final check
- [x] 5.1 README and full gate
  - **Implementation:** README section "Reviewer agent": the modes, what blocks, cost, and why it needs branch isolation.
  - **Test plan:** the full gate exits 0, and every scenario in this change maps to a passing test.

## 6. Manual (non-gating)
- [ ] 6.1 Real reviewer on a scratch repo
  - **Implementation:** on a scratch clone, set `reviewer: "blocking"` with `reviewerModel: "haiku"` and run a task whose tests are deliberately weak.
  - **Test plan:** checklist: the reviewer answer parses (not `inconclusive`); a real finding leads to a retry; cost appears in History. Record the verdict quality here.
  - **Status at archive (2026-12-02):** not done (allowed at archive).
