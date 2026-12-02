# Proposal: build-ralph-gui

## Why
Running Ralph + OpenSpec today means stitching together slash commands, a separate loop CLI, a YAML task list and hand-written permission files. The steps don't connect: plans land in `tasks.md`, the loop reads `project.yml`, and headless Claude is blocked on its first edit. We want one local tool where you pick a repo, plan a change, implement it with a **Single pass / Loop** switch, and validate it, all from the browser.

## What
A local web app (`npx ralph-gui [repoPath]`) with three screens:

1. **Plan**: type an idea and Claude writes `openspec/changes/<name>/` (proposal, spec deltas, tasks). Files are shown and editable in the UI before you continue.
2. **Implement**: shows tasks parsed from the selected change's `tasks.md`. You choose:
   - **Single pass**: each selected task gets one Claude run, then the validators run once. No retry.
   - **Loop until green**: each task is retried with the failing validator output fed back, until the validators pass or a limit is hit (max attempts per task, total USD budget).
   Live Claude output streams in. A **Stop** button kills the run.
3. **Validate**: runs the validators (typecheck/test/lint/build, auto-detected from `package.json` or set in config) and shows pass/fail with output.

Key design decisions:
- **`tasks.md` is the only task list.** The tool, not Claude, ticks a checkbox, and only after validators pass.
- **Explicit permissions on every run.** `--allowedTools` and `--permission-mode acceptEdits` come from `.ralph/config.json` with safe defaults, so headless runs never stall on a prompt.
- **Works on new or existing repos.** If `openspec/` is missing, the UI offers "Initialize", which creates `openspec/{specs,changes,archive}` and a `project.md` stub. It never touches source code.
- **Deterministic core.** The runner is a state machine with an injected process spawner, so loop and single-pass behavior is fully unit-tested with a fake `claude`.

## Scope
- Repo: new standalone project at `Desktop/ralph-gui`.
- Server (Hono + SSE), core logic, React UI, CLI entry.
- Per-repo config `.ralph/config.json` and JSONL run logs in `.ralph/runs/`.
- Optional git checkpoint commit after each passing task (off by default).

## Non-goals
- No cloud hosting, accounts or multi-user use. Localhost only.
- No Anthropic API key or Agent SDK. The engine is the user's installed Claude Code CLI.
- No parallel tasks (one Claude process at a time).
- No in-app archive flow (v2). No editing of `openspec/specs/` from the UI beyond viewing.
- No reading of ralphy-spec's `project.yml` tasks.
- No Electron/desktop packaging.

## Risks
- **CLI output format changes.** `stream-json` events may evolve. Mitigation: parse defensively (unknown events are shown as raw lines) and isolate parsing in `src/core/claude.ts`.
- **Runaway cost.** Mitigation: per-call `--max-budget-usd`, a run-level budget summed from each result event's `total_cost_usd`, max attempts per task, and a Stop button. Defaults: 5 attempts per task, $5 per run.
- **Unsafe commands.** Mitigation: default allowed tools are file tools plus `Bash(npm run *)`, `Bash(npm test*)`, `Bash(npx vitest *)`. Never `bypassPermissions`. Server binds to `127.0.0.1`.
- **Claude edits checkboxes itself.** Mitigation: the prompt says not to, and after each attempt the tool restores the original checkbox state of `tasks.md` before applying its own tick.
- **Windows process handling.** Mitigation: Stop uses tree-kill semantics (`taskkill /T /F` on win32), covered by a test of the command the stop logic chooses.
