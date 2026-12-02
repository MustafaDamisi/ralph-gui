# Tasks: add-parallel-agents

Start only after `add-reviewer-agent` is archived (the per-task attempt loop includes the reviewer gate). Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Tests never spawn the real `claude` and never use the network. Git tests use real git in temp repos, and tests set `RALPH_GUI_HOME` to a temp folder so worktrees are created there.

## 1. Refactor first (no behavior change)
- [x] 1.1 Extract the attempt loop
  - **Implementation:** move the per-task loop (budget check → Claude → restore checkboxes → validators → reviewer gate → decision) out of `ImplementRun.execute` into `runTaskAttempts(ctx, task, { cwd, maxBudgetPerCall, onPassed })`, returning `{ status, attempts }`. `ImplementRun` with `agents: 1` calls it sequentially with `cwd = root`.
  - **Test plan:** all existing runner, isolation, reviewer and review tests pass unchanged (this is the guard that the refactor didn't change behavior).

## 2. Git and worktrees
- [x] 2.1 Git helpers and `src/core/worktree.ts`
  - **Implementation:**
    - Git helpers: `worktreeAdd(path, commit)` (`worktree add --detach`), `worktreeRemove(path)` (`--force`), `worktreePrune()`, `cherryPick(commit)` (on conflict: `cherry-pick --abort`, then throw `GitConflictError`), `amendAll()` (`add -A` excluding `.ralph`, `commit --amend --no-edit --no-verify`).
    - `worktree.ts`: `repoKey(root)`, `worktreePath(root, runId, taskId)`, `createTaskWorktree(...)` with the `worktreeSetup` handling (junction on win32 via `fs.symlink(target, link, 'junction')`), `removeRunWorktrees(root, runId)`.
    - Add the `worktreeSetup` config key.
  - **Test plan:** `tests/core/worktree.test.ts` (real git) covers: a worktree created at HEAD and removed; *Linked node_modules*; a setup command run through an exec spy; a failing setup command reported with its output; cherry-pick of a clean commit; a cherry-pick conflict aborts and leaves a clean tree. `tests/core/config.test.ts` covers *Default and command*.

## 3. Scheduler
- [x] 3.1 `src/core/parallel.ts`
  - **Implementation:**
    - A scheduler with up to `agents` concurrent `runTaskAttempts` calls in file order, each in a fresh worktree per attempt. On pass, a landing lock (promise chain) performs the landing steps. Conflicts become failures (loop: retry from the new HEAD; single: `conflict`).
    - Blocked stops scheduling, stop kills every live handle, and cleanup runs in `finally`.
    - Add `conflict` to `TaskStatus` and the `task_finished` statuses, and `agents` to `RunnerOptions`.
  - **Test plan:** `tests/core/parallel.test.ts` (real git, fake Claude with release control, injected exec) covers *Two at a time*, *Requires branch isolation*, *Isolated edits*, *One commit per task, in landing order*, *Conflict in single-pass*, *Conflict retried in loop mode*, *Budget split* and *Stop kills all agents*.

## 4. Server
- [x] 4.1 `agents` on `POST /api/runs`
  - **Implementation:** validate `agents` (integer 1–4); when it's above 1, call `checkPreconditions` and refuse if the isolation isn't `branch`.
  - **Test plan:** `tests/server/parallel-api.test.ts` covers *Invalid agents* and *Parallel needs git*, plus a happy path with `agents: 2` on a git temp repo whose events end in `completed`.

## 5. UI
- [x] 5.1 Agents control, log prefixes and filter
  - **Implementation:** an Agents select in the Implement toolbar (disabled with a tooltip when isolation ≠ branch). `reduceRunEvent` keeps per-line task ids (logs become `{ text, taskId? }`, still capped at 5,000 lines). There's a "Show" filter, and a `conflict` pill style.
  - **Test plan:** `tests/ui/parallel.test.tsx` covers *Two agents requested*, *Filtered output* and *Disabled without branch isolation*; existing Implement/History tests stay green.

## 6. Docs and final check
- [x] 6.1 README and full gate
  - **Implementation:** README section "Parallel agents": when to use it, worktrees and `worktreeSetup`, how landing and conflicts work, and the warnings about tests that share ports or databases.
  - **Test plan:** the full gate exits 0, and every scenario in this change maps to a passing test.

## 7. Manual (non-gating)
- [ ] 7.1 Parallel run on a real change
  - **Implementation:** on a scratch clone with 4+ independent tasks, run with Agents = 3 in loop mode, then review and merge.
  - **Test plan:** checklist: wall-clock time is clearly lower than sequential; the Review tab shows one commit per task; no `ralph-gui/worktrees` folders remain; Stop mid-run leaves no `claude` processes. Record timings here.
  - **Status at archive (2026-12-02):** not done (allowed at archive).
