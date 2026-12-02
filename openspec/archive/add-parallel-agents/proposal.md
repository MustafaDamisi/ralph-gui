# Proposal: add-parallel-agents

Last of four planned changes (`add-quick-actions` → `add-reviewer-agent` → `add-built-in-terminal` → **`add-parallel-agents`**). Implement it last: it touches the runner most, and it reuses the reviewer gate when that is enabled.

## Why
Tasks run one at a time, so a change with ten independent tasks (several screens, endpoints, docs) takes ten sequential Claude sessions. Many tasks don't depend on each other, and running 2–4 at once shortens the wall-clock time a lot.

## What
- Implement runs get an **Agents** setting, 1–4 (default 1, which is today's behavior unchanged). With more than 1, up to that many tasks run at the same time, starting in file order.
- **Each task gets its own git worktree**, created from the run branch's current HEAD under `~/.ralph-gui/worktrees/…` (outside the repo, so the repo's tools never see it). Claude and the validators run there, so agents can't overwrite each other's files.
- **Dependencies:** `worktreeSetup` in config:
  - `"link"` (default): link the repo's `node_modules` into the worktree (a junction on Windows), which is fast.
  - `"none"`: no setup.
  - Any other string: a setup command run in the worktree (e.g. `npm ci`).
- **Landing a finished task:**
  1. The worktree commit (without the `tasks.md` tick, to avoid checkbox conflicts) is cherry-picked onto the run branch in the main working tree, one task at a time (a lock).
  2. Then the tick is added and the commit amended, so it's still exactly **one commit per task** in the review session.
  3. A cherry-pick conflict aborts cleanly. In loop mode the task retries from the new HEAD (counting as an attempt); in single-pass it ends with the new status `conflict`.
- **Shared limits:**
  - One run budget. Each Claude call gets at most `remaining / agents` as `--max-budget-usd`, so parallel calls can't overshoot much.
  - A blocked task stops new tasks from starting; running ones finish.
  - Stop kills every agent.
- Parallel runs **require branch isolation** (git with review branches).
- **UI:** an "Agents" control on Implement. Log lines are prefixed with `[task id]` and can be filtered by task, and the task list shows which tasks are running at once.

## Scope
- `src/core/worktree.ts`: create, set up and remove worktrees, plus the repo key.
- `src/core/parallel.ts`: a scheduler that reuses the single-task attempt loop, extracted from `ImplementRun` into a function that takes a `cwd`.
- Git helpers: `worktreeAdd`, `worktreeRemove`, `worktreePrune`, `cherryPick` (abort on conflict), `amendAll`.
- Config `worktreeSetup`, an `agents` request field, the `conflict` task status, and UI changes.

## Non-goals
- Deciding automatically which tasks are independent. The user selects the tasks; file order and conflict handling cover the rest.
- More than 4 agents, distributing agents across machines, or different models per agent.
- Running plan runs or validate runs in parallel.
- Isolating anything beyond the file tree (ports, databases and caches shared by tests are the user's concern; see risks).

## Risks
- **Tests that clash when run concurrently** (fixed ports, shared temp files or databases). Mitigation: the default stays 1 agent; the docs warn; validators run in separate worktrees, so file-level clashes are avoided.
- **A linked `node_modules` being written concurrently** (tool caches). Mitigation: `worktreeSetup` can be a real install command instead.
- **Dependent tasks run in parallel produce conflicts or broken builds.** Mitigation: cherry-pick conflicts abort cleanly and retry from the newer HEAD; validators run before landing; tasks start in file order.
- **Leftover worktrees after crashes.** Mitigation: `git worktree prune` plus removal of the run's worktree folder at run end, and again at the next run start.
- **Budget overshoot.** Mitigation: per-call budget = remaining / agents, and a budget check before every attempt.
