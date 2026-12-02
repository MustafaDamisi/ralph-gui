# Ralph GUI

A local web app for running the **OpenSpec + Ralph** workflow (Plan → Implement → Validate) against any repository, with your installed **Claude Code CLI** as the engine.

- **Overview**: branch, ahead/behind, uncommitted files, recent commits, every open change with its progress, the pending review and recent runs, all on one page.
- **Plan**: describe an idea; Claude writes `openspec/changes/<name>/` (proposal, spec deltas, `tasks.md`). Review and edit the files in the browser.
- **Implement**: pick tasks from `tasks.md` and run them in **Single pass** or **Loop until green** mode, with live Claude output and a Stop button.
- **Review**: every passing task is one commit on a `ralph/<id>` branch. Read each diff, then Accept, Reject (revert) or Retry with a note, and Merge into your branch when you're done.
- **Validate**: run the repo's validators (typecheck / test / lint / build) and see pass/fail with output.
- **History**: every past run with status, duration and cost, cost totals (today / last 7 days / all time), and a full replay of any run's output.
- **Specs**: read-only browser for `openspec/specs/` (requirements and scenarios per domain).
- **Settings**: edit `.ralph/config.json` in a form, validated by the same safety rules as loading.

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

## Working across repos

Click the repository path in the header to switch repos without restarting: pick one of your 10 most recent repos or paste a folder path. Switching is refused while a run is active. The recent list lives in `~/.ralph-gui/recent.json` (set `RALPH_GUI_HOME` to keep it elsewhere). The server still only listens on `127.0.0.1` and never lists your filesystem.

## Implement modes

| Mode                 | What happens per selected task                                                                                                                                                                                                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Single pass**      | One Claude run, then all validators once. Pass → the box is ticked. Fail → the task is marked `failed` and the run moves on to the next task. No retries.                                                                                                                                              |
| **Loop until green** | Claude run → validators, repeated with the failing validator output (last 4,000 chars) fed back into the prompt, until everything passes (tick, next task) or `maxAttemptsPerTask` is reached. Then the task is `blocked` and the whole run stops, so later tasks never build on a broken one. |

Tasks run in file order, one Claude process at a time. After every attempt, any checkbox Claude changed in `tasks.md` is reverted; other edits are kept.

The run also stops when the summed cost (`total_cost_usd` from each Claude result) reaches `runBudgetUsd` (status `budget_exceeded`), or when you press **Stop**, which kills the Claude process tree (`taskkill /T /F` on Windows).

## Review and undo

In a git repository (the default `"isolation": "branch"`), nothing Claude does reaches your branch until you approve it.

1. **Start from a clean tree.** An implement run refuses to start if there are uncommitted changes, with the message "commit or stash them first". Two exceptions: `.ralph/` (run logs and review state) and the selected change's own folder `openspec/changes/<change>/`. A freshly written plan is committed first on the run branch as `ralph: plan <change>`. Detached HEAD and repos with no commits are refused too.
2. **Run branch.** The run creates `ralph/<id>` from your current branch and stays on it afterwards, so you can also look at the changes in your editor. Later implement runs started while you're on that branch add to the same review.
3. **One commit per task.** A task that passes its validators is committed as `ralph: <id> <title>`, together with its `tasks.md` tick. A task that fails, is blocked or is stopped is rolled back (`git reset --hard` + `git clean -fd`) to the last good commit, so the next task starts clean. Ignored files such as `node_modules/` and the `.ralph/` folder are never touched.
4. **Review tab.** For each task you get its files with `+/−` counts and a colored diff:
   - **Accept** keeps the commit.
   - **Reject** reverts it on the run branch. If a later task changed the same lines, the reject is refused; reject the later task first. Conflicts that are only about `tasks.md` checkboxes are resolved automatically.
   - **Retry with note** reverts the task and runs it again (Single pass or Loop) with your note added to Claude's prompt.
5. **Finish.** **Merge into `<base>`** becomes available when every task is accepted or rejected. It merges with `--no-ff` and deletes the run branch; on a merge conflict it aborts and tells you. **Discard run** checks out the base branch and deletes the run branch, as if the run never happened.

Commits on the run branch use `--no-verify`, because the configured validators are already the gate and pre-commit hooks (lint-staged etc.) would slow every task down. The final merge into your branch runs hooks normally. If git has no `user.email`, run-branch commits use `Ralph GUI <ralph-gui@localhost>`.

Set `"isolation": "none"` (or use a folder that isn't a git repo) to edit in place, as before. The header then shows **"No undo: changes are made in place"**.

## Archiving a change

When a change is finished, click **Archive change** (on Implement, or next to the change on Overview). Ralph GUI then:

1. Refuses if tasks are still open, unless you tick **Allow** for each one. Allowed open tasks get a "Status at archive" note in the archived `tasks.md`.
2. Runs all validators. Any failure stops the archive and nothing changes.
3. Merges the change's spec deltas into `openspec/specs/`: ADDED requirements are appended, MODIFIED ones replace the requirement with the same name, REMOVED ones are deleted. The merge is computed completely first, so a missing requirement name aborts with nothing written.
4. Moves the change to `openspec/archive/<name>/`.

Nothing is committed: review the spec diff with git and commit it yourself.

## Configuration: `<repo>/.ralph/config.json`

All keys are optional and merged over these defaults:

```json
{
  "allowedTools": ["Read", "Edit", "Write", "Glob", "Grep", "Bash(npm run *)", "Bash(npm test*)", "Bash(npx vitest *)"],
  "model": null,
  "maxAttemptsPerTask": 5,
  "runBudgetUsd": 5,
  "checkpointCommits": false,
  "isolation": "branch",
  "validators": [{ "id": "test", "command": "npm run test" }]
}
```

| Key                  | Meaning                                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allowedTools`       | Passed to Claude as `--allowedTools`. Plan runs always use file tools only (`Read`, `Write`, `Edit`, `Glob`, `Grep`), never a shell.                          |
| `model`              | Passed as `--model` when set (e.g. `"sonnet"`).                                                                                                               |
| `maxAttemptsPerTask` | Loop mode: attempts before a task is `blocked`.                                                                                                               |
| `runBudgetUsd`       | Max USD per run. Each Claude call also gets `--max-budget-usd` set to the remaining budget.                                                                   |
| `checkpointCommits`  | Only with `isolation: "none"`: when `true` and the repo is a git repo, `git add -A` + `git commit -m "ralph: <id> <title>"` after each passing task. (Branch mode always commits.) |
| `isolation`          | `"branch"` (default): run on a `ralph/<id>` branch with per-task commits and the Review tab. `"none"`: edit the working tree in place, with no undo.                       |
| `validators`         | Commands that must exit 0. If omitted, detected from `package.json` scripts `typecheck`, `test`, `lint`, `build` (in that order) as `npm run <name>`. |

You can also edit these on the **Settings** screen. It only writes values that differ from the defaults, rejects unknown keys (typo protection) and invalid values with the same rules as loading, never leaves a half-written file, and warns when `allowedTools` grants unrestricted shell access (`Bash`, `Bash(*)`).

Every run is logged as JSON lines to `<repo>/.ralph/runs/<runId>.jsonl`, and review state lives in `<repo>/.ralph/reviews/`. Ralph never commits `.ralph/`, but add `.ralph/runs` and `.ralph/reviews` to the target repo's `.gitignore` to keep `git status` tidy.

## Safety defaults

- Claude always runs with `--permission-mode acceptEdits` and an explicit `--allowedTools` list, so headless runs never stall on a prompt. `bypassPermissions` / `--dangerously-skip-permissions` are never used; a config asking for `bypassPermissions` is rejected.
- The default shell access is limited to `npm run *`, `npm test*` and `npx vitest *`.
- The server binds to `127.0.0.1` only, rejects requests whose `Host` isn't `127.0.0.1:<port>` / `localhost:<port>` (DNS-rebinding protection) and rejects cross-origin writes.
- File writes from the UI are confined to `openspec/changes/<name>/`.
- In git repos, each task is an isolated commit on a review branch; failed work is rolled back, and nothing reaches your branch until you merge it. Git always runs with an argument list, never through a shell.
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
