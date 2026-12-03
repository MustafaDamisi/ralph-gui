# Tasks: token-quick-wins

Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Tests never spawn the real `claude` and never use the network. Patch scripts containing backslashes go through files, not shell heredocs.

## 1. Baseline
- [x] 1.1 Record the "before" numbers (manual, do first)
  - **Status:** skipped at the owner's request (2026-12-03); no measurement recorded.
  - **Implementation:** on a scratch clone of a small repo, pick 3 representative tasks (small / medium / large) and run each in Loop mode on the current code. Write down per task: cost, attempts, pass/fail, and the run id.
  - **Files:** openspec/changes/token-quick-wins/tasks.md
  - **Test plan:** the numbers are written under this task.

## 2. Config
- [x] 2.1 `failFastValidators` and `maxAttemptsPerTask` default 3
  - **Implementation:** in `src/core/config.ts`, `DEFAULT_CONFIG.maxAttemptsPerTask = 3`; add `failFastValidators: boolean` (default `true`, boolean check in `mergeConfig`, added to `CONFIG_KEYS`). Add a Settings checkbox "Stop validators at the first failure (implement runs)". README Configuration table.
  - **Files:** src/core/config.ts, web/src/screens/SettingsScreen.tsx, web/src/api.ts, README.md, tests/core/config.test.ts
  - **Test plan:** `tests/core/config.test.ts`: *Defaults without config* (now 3 and `failFastValidators` true) and *Bad fail-fast value refused*; existing tests that assumed 5 attempts by default are updated, and the proposal notes it.

## 3. Validators
- [x] 3.1 Fail-fast in `runValidators`
  - **Implementation:** add `failFast?: boolean` to `RunValidatorsOptions` in `src/core/validators.ts`, breaking after the first failed result. `runner.ts` passes `config.failFastValidators` for implement attempts; `ValidateRun` and `ArchiveRun` pass `false`.
  - **Files:** src/core/validators.ts, src/core/runner.ts, src/core/runs.ts, tests/core/validators.test.ts, tests/core/runner.test.ts
  - **After:** 2.1
  - **Test plan:** *Stops at the first failure*, *Validate tab runs everything* and *Opt out*.

## 4. Prompts
- [x] 4.1 Runner runs the validators; terse line everywhere
  - **Implementation:** in `src/core/prompts.ts`, rewrite the Validators section of `buildImplementPrompt` (heading "Validators (the runner runs these after you finish)" plus the exact instruction from the spec) and add an exported `TERSE_LINE` constant used by the implement, conflict and plan prompts and by `buildReviewerPrompt`. The plan procedure in `src/core/templates/plan.ts` gets the line too.
  - **Files:** src/core/prompts.ts, src/core/templates/plan.ts, src/core/reviewer.ts, tests/core/prompts.test.ts, tests/core/reviewer.test.ts
  - **Test plan:** *No self-validation* and *Every prompt is terse*; existing prompt tests stay green.

## 5. Reviewer diff
- [x] 5.1 15k limit and `Files:`-focused diff
  - **Implementation:** in `src/core/reviewer.ts`, `DIFF_LIMIT = 15_000`, plus `focusDiff(diff, files)`, which splits a unified diff on `diff --git a/… b/…` headers and keeps the sections whose path overlaps a hinted path (reuse `overlaps` from `scheduler.ts`). The runner passes `task.files`.
  - **Files:** src/core/reviewer.ts, src/core/runner.ts, tests/core/reviewer.test.ts
  - **After:** 4.1
  - **Test plan:** *Long diff truncated* (now 15,000) and *Diff focused on the task's files*; *Read-only reviewer* stays green.

## 6. Docs and measurement
- [x] 6.1 README and full gate
  - **Implementation:** README: note that Claude runs only the most relevant test (the runner runs the rest), `failFastValidators`, and the new attempts default.
  - **Files:** README.md
  - **Test plan:** the full gate exits 0, and every scenario in this change maps to a passing test.
- [x] 6.2 Record the "after" numbers (manual, non-gating)
  - **Status:** skipped at the owner's request (2026-12-03); no measurement recorded.
  - **Implementation:** re-run the same 3 tasks from 1.1 on the new code and record the same numbers. Keep a change only if cost is ≥ 30% lower without more `blocked`/`failed`; otherwise revert the responsible part and note why.
  - **Files:** openspec/changes/token-quick-wins/tasks.md
  - **After:** 1.1
  - **Test plan:** both sets of numbers are written here, with the % change.
