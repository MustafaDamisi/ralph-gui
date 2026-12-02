# Ralph GUI

A local web app for running the **OpenSpec + Ralph** workflow (Plan → Implement → Validate) against any repository, with your installed **Claude Code CLI** as the engine.

- **Plan**: describe an idea; Claude writes `openspec/changes/<name>/` (proposal, spec deltas, `tasks.md`). Review and edit the files in the browser.
- **Implement**: pick tasks from `tasks.md` and run them in **Single pass** or **Loop until green** mode, with live Claude output and a Stop button.
- **Validate**: run the repo's validators (typecheck / test / lint / build) and see pass/fail with output.

`tasks.md` is the only task list. Ralph GUI, not Claude, ticks a checkbox, and only after the validators pass.

## Requirements

- Node.js 20 or newer
- [Claude Code](https://claude.com/claude-code) installed and logged in (`claude --version` must work)

## Install and run

```bash
npm install
npm run build
node dist/bin/ralph-gui.js <path-to-repo>     # or: npx ralph-gui <path-to-repo> once installed/linked
```

Options:

| Option       | Default           | Meaning                                  |
| ------------ | ----------------- | ---------------------------------------- |
| `repoPath`   | current directory | Repository to work on                    |
| `--port <n>` | `4317`            | Port on `127.0.0.1`                      |
| `--no-open`  | (opens browser)   | Don't open the browser automatically     |

If the repo has no `openspec/` folder, the UI offers **Initialize OpenSpec**, which creates `openspec/{specs,changes,archive}` and a `project.md` stub. It never touches your source code.

## Implement modes

| Mode                 | What happens per selected task                                                                                                                                                                                                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Single pass**      | One Claude run, then all validators once. Pass → the box is ticked. Fail → the task is marked `failed` and the run moves on to the next task. No retries.                                                                                                                                              |
| **Loop until green** | Claude run → validators, repeated with the failing validator output (last 4,000 chars) fed back into the prompt, until everything passes (tick, next task) or `maxAttemptsPerTask` is reached. Then the task is `blocked` and the whole run stops, so later tasks never build on a broken one. |

Tasks run in file order, one Claude process at a time. After every attempt, any checkbox Claude changed in `tasks.md` is reverted; other edits are kept.

The run also stops when the summed cost (`total_cost_usd` from each Claude result) reaches `runBudgetUsd` (status `budget_exceeded`), or when you press **Stop**, which kills the Claude process tree (`taskkill /T /F` on Windows).

## Configuration: `<repo>/.ralph/config.json`

All keys are optional and merged over these defaults:

```json
{
  "allowedTools": ["Read", "Edit", "Write", "Glob", "Grep", "Bash(npm run *)", "Bash(npm test*)", "Bash(npx vitest *)"],
  "model": null,
  "maxAttemptsPerTask": 5,
  "runBudgetUsd": 5,
  "checkpointCommits": false,
  "validators": [{ "id": "test", "command": "npm run test" }]
}
```

| Key                  | Meaning                                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allowedTools`       | Passed to Claude as `--allowedTools`. Plan runs always use file tools only (`Read`, `Write`, `Edit`, `Glob`, `Grep`), never a shell.                          |
| `model`              | Passed as `--model` when set (e.g. `"sonnet"`).                                                                                                               |
| `maxAttemptsPerTask` | Loop mode: attempts before a task is `blocked`.                                                                                                               |
| `runBudgetUsd`       | Max USD per run. Each Claude call also gets `--max-budget-usd` set to the remaining budget.                                                                   |
| `checkpointCommits`  | When `true` and the repo is a git repo: `git add -A` + `git commit -m "ralph: <id> <title>"` after each passing task.                                         |
| `validators`         | Commands that must exit 0. If omitted, detected from `package.json` scripts `typecheck`, `test`, `lint`, `build` (in that order) as `npm run <name>`. |

Every run is logged as JSON lines to `<repo>/.ralph/runs/<runId>.jsonl` (add `.ralph/runs` to the target repo's `.gitignore`).

## Safety defaults

- Claude always runs with `--permission-mode acceptEdits` and an explicit `--allowedTools` list, so headless runs never stall on a prompt. `bypassPermissions` / `--dangerously-skip-permissions` are never used; a config asking for `bypassPermissions` is rejected.
- The default shell access is limited to `npm run *`, `npm test*` and `npx vitest *`.
- The server binds to `127.0.0.1` only, rejects requests whose `Host` isn't `127.0.0.1:<port>` / `localhost:<port>` (DNS-rebinding protection) and rejects cross-origin writes.
- File writes from the UI are confined to `openspec/changes/<name>/`.
- Budget and attempt limits plus the Stop button bound the cost of every run.

## Development

```bash
npm run dev -- <path-to-repo>   # API via tsx watch on :4317 + Vite on http://127.0.0.1:5173
npm run typecheck
npm test                        # Vitest: core + server in Node, UI in jsdom. Never spawns real claude.
npm run lint
npm run build                   # tsc → dist/, vite → dist/web
```

Layout: `src/core/` (pure logic: workspace, tasks.md, config, Claude process, prompts, runner), `src/server/` (Hono API + SSE), `web/` (React UI), `bin/ralph-gui.ts` (CLI).
