# Tasks: token-context-pruning

Start after `history-cost`, `multi-language` and `model-preferences` are archived. Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Tests never spawn the real `claude` and never use the network.

## 1. Measure and investigate
- [ ] 1.1 Baseline with History (manual)
  - **Implementation:** re-run the 3 reference tasks from `token-quick-wins` 1.1 on the current code and record the per-task cost, tokens and attempts from History.
  - **Files:** openspec/changes/token-context-pruning/tasks.md
  - **Test plan:** the numbers are recorded here.
- [ ] 1.2 Investigate caching and session reuse (#13)
  - **Implementation:** with the installed CLI, check `claude --help` for `--continue`/`--resume`/session options, and compare `cache_read_input_tokens` on two consecutive tiny `-p` calls with an identical prompt prefix. Record the findings. Implement only if it works without a new dependency; otherwise close as "investigated, not available".
  - **Files:** openspec/changes/token-context-pruning/proposal.md, openspec/changes/token-context-pruning/tasks.md
  - **Test plan:** the findings are written in the proposal under "Caching findings", with the commands used.

## 2. Context
- [ ] 2.1 Relevant specs and the task block only (#7)
  - **Implementation:** `relevantContextPaths(root, change, task)` in `change.ts` (stop-word list as a constant); `taskBlock(md, id)` in `tasks-file.ts`; the prompt uses both; the fallback warning.
  - **Files:** src/core/change.ts, src/core/tasks-file.ts, src/core/prompts.ts, src/core/runner.ts, tests/core/context.test.ts, tests/core/prompts.test.ts
  - **Test plan:** *One domain of three* and *Fallback to all*.
- [ ] 2.2 Inline small files (#11)
  - **Implementation:** `inlineFiles(root, files)` with the size guards, read fresh per attempt (worktree `cwd` in parallel runs).
  - **Files:** src/core/prompts.ts, src/core/runner.ts, tests/core/context.test.ts
  - **After:** 2.1
  - **Test plan:** *Small files inlined* and *Too big stays a path*.
- [ ] 2.3 Shared spec digest for parallel agents (#14)
  - **Implementation:** build the digest once in `ImplementRun.execute` (using `parseSpec` from `spec-index.ts`) when `agents > 1`, passed through `TaskCtx`.
  - **Files:** src/core/runner.ts, src/core/prompts.ts, tests/core/parallel.test.ts
  - **After:** 2.1
  - **Test plan:** *Digest built once*.

## 3. Fewer wasted calls
- [ ] 3.1 Stop on repeated failure (#9)
  - **Implementation:** `failureSignature(failures)` with normalization; compare with the previous failed attempt in `runTask` (not counting conflict resolutions).
  - **Files:** src/core/runner.ts, tests/core/repeat-failure.test.ts
  - **Test plan:** *Identical failure twice* and *Different failures keep going*.
- [ ] 3.2 `reviewerWhen` (#10)
  - **Implementation:** the config key (default `"always"`), the skip rule in `runReviewer`, verdict `skipped` in the events/types, and the Review tab label.
  - **Files:** src/core/config.ts, src/core/runner.ts, src/core/events.ts, web/src/screens/ReviewScreen.tsx, web/src/runState.ts, tests/core/reviewer-gate.test.ts
  - **Test plan:** *Trivial diff skipped*; the existing reviewer gate tests stay green with the default.
- [ ] 3.3 Opt-in scoped shell (#12)
  - **Implementation:** the `restrictToolsPerTask` key; `toolsForTask(config, task, language)` in `runner.ts`.
  - **Files:** src/core/config.ts, src/core/runner.ts, tests/core/runner.test.ts
  - **Test plan:** *Restricted for one task*, and with the flag off the tools are unchanged.

## 4. Docs, proof and final check
- [ ] 4.1 README and full gate
  - **Implementation:** README "Keeping costs down": relevant-context rules, inlining, repeated-failure stop, `reviewerWhen`, `restrictToolsPerTask`, and the caching findings.
  - **Files:** README.md
  - **Test plan:** the full gate exits 0, and every scenario in this change maps to a passing test.
- [ ] 4.2 "After" numbers (manual, non-gating)
  - **Implementation:** re-run the 3 reference tasks and compare with 1.1. Revert any item that raised `blocked`/`failed`, noting why.
  - **Files:** openspec/changes/token-context-pruning/tasks.md
  - **After:** 1.1
  - **Test plan:** before/after numbers recorded, with total cost ≥ 30% lower and no quality regression.
