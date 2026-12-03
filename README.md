# Ralph GUI

A local web app for running the **OpenSpec + Ralph** workflow (Plan → Implement → Validate) against any repository, with your installed **Claude Code CLI** as the engine.

- **Overview**: branch, ahead/behind, uncommitted files, recent commits, every open change with its progress, the pending review and recent runs, all on one page.
- **Plan**: describe an idea; Claude writes `openspec/changes/<name>/` (proposal, spec deltas, `tasks.md`). Review and edit the files in the browser.
- **Implement**: pick tasks from `tasks.md` and run them in **Single pass** or **Loop until green** mode, with live Claude output and a Stop button.
- **Review**: every passing task is one commit on a `ralph/<id>` branch. Read each diff, then Accept, Reject (revert) or Retry with a note, and Merge into your branch when you're done.
- **Validate**: run the repo's validators (typecheck / test / lint / build) and see pass/fail with output.
- **History**: every past run with status, duration, cost and tokens; search, filters, sorting, export and stats (see [History](#history)).
- **Specs**: read-only browser for `openspec/specs/` (requirements and scenarios per domain).
- **Settings**: edit `.ralph/config.json` in a form, validated by the same safety rules as loading.

`tasks.md` is the only task list. Ralph GUI, not Claude, ticks a checkbox, and only after the validators pass.

## Requirements

- Node.js 20 or newer (to run Ralph GUI itself)
- [Claude Code](https://claude.com/claude-code) installed and logged in (`claude --version` must work)
- The repository you work on can be **Node, Python, Go, Rust, PHP or Java** (see [Supported languages](#supported-languages)); that language's own tools must be installed for its validators to run.

## Supported languages

Ralph GUI looks for one marker file at the repository root (no recursive search, no commands run). The first match wins; others are shown in Settings as "also detected". Override it in Settings or with `"language"` in `.ralph/config.json`, and a manual `validators` list always wins over detection.

| Language | Detected by | Validators detected (only when the tool's config is present) | Default shell tools |
| --- | --- | --- | --- |
| Node | `package.json` | `typecheck`, `test`, `lint`, `build` scripts, run with the lockfile's package manager (`pnpm run`, `yarn`, `bun run`, else `npm run`) | `npm run *`, `npm test*`, `npx vitest *`, `node --test*` |
| Python | `pyproject.toml`, `requirements.txt`, `pytest.ini`, `setup.py`, `Pipfile` | `mypy .` (mypy config), `python -m pytest -q` (pytest config) else `python -m unittest`, `ruff check .` (ruff config) else `flake8 .` (flake8 config) | `python -m pytest *`, `python -m unittest *`, `ruff *`, `mypy *` |
| Go | `go.mod` | `go test ./...`, `go vet ./...`, `go build ./...` | `go test/vet/build/fmt *` |
| Rust | `Cargo.toml` | `cargo test`, `cargo clippy -- -D warnings` (if clippy is mentioned in `Cargo.toml` or `.cargo/config.toml`), `cargo build` | `cargo test/clippy/build/fmt *` |
| PHP | `composer.json` | `vendor/bin/phpunit` (`phpunit.xml`) else `composer test` (a `test` script), `vendor/bin/phpstan analyse` (`phpstan.neon`) | `vendor/bin/phpunit *`, `composer *` |
| Java | `pom.xml`, `build.gradle`, `build.gradle.kts` | Maven: `mvn test`, `mvn package -DskipTests`; Gradle: `./gradlew test`, `./gradlew build -x test` (`gradlew.bat` on Windows); checkstyle only with a `checkstyle.xml` | `mvn test *`, `./gradlew test *` |

No default list ever allows unrestricted shell (`Bash` or `Bash(*)`). With parallel agents, `worktreeSetup: "link"` links `node_modules` for Node only: Python's `.venv` holds absolute paths and Go/Rust/PHP/Java caches are global, so those worktrees link nothing (the run log says so). Set `worktreeSetup` to a command such as `"pip install -e ."` if a worktree needs setup. Implement prompts name the language in one line ("Project language: Python. Use pytest, ruff check as configured.").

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

## Starting from scratch

Open any folder, even one without git. On **Overview**, click **Initialize git** (creates a `main` branch and a `.gitignore` with `node_modules/`, `.ralph/runs/`, `.ralph/reviews/` and `.env*`, without committing). You then see exactly which files the first commit will contain. Likely secrets (`.env*`, `*.pem`, `*.key`, `id_rsa*`, `*credentials*.json`) are flagged and need an explicit "I checked these files". If git doesn't know your name and email yet, you enter them (saved to the repo's local git config). After that first commit, review and undo work.

## Choosing a model per run

Plan, Implement and **Retry with note** each have a **Model** picker: *Default* (the repo's `model` setting, or Claude Code's default), *Opus*, *Sonnet*, *Haiku*, or *Custom…* for any model id. The choice applies to that run only, is remembered per repo in your browser, and appears in **History**.

## Open in your own tools

**Open in…** in the header launches your terminal (Windows Terminal when installed, otherwise cmd), your editor (`editor` setting, default `code`) or your file manager, in the repo folder.

## Terminal

The **Terminal** tab gives you up to 4 real shell sessions (PowerShell on Windows, `$SHELL` elsewhere) in the repo folder, rendered with xterm.js. They survive a page reload (the last 256 KB of output is replayed). Closing a terminal, or quitting Ralph GUI, kills the shell and everything it started.

- **Safety:** besides the `127.0.0.1`/Host/Origin checks, every terminal request needs a random token created when Ralph GUI starts (sent as an `X-Ralph-Token` header, which other websites cannot send). Turn the terminal off for a repo with `"terminal": false` in `.ralph/config.json`.
- **If it says "Terminal unavailable":** the optional native module failed to install. Run `npm install @lydell/node-pty` in the ralph-gui folder and restart.

## Working across repos

Click the repository path in the header to switch repos without restarting: pick one of your 10 most recent repos or paste a folder path. Switching is refused while a run is active. The recent list lives in `~/.ralph-gui/recent.json` (set `RALPH_GUI_HOME` to keep it elsewhere). The server still only listens on `127.0.0.1` and never lists your filesystem.

## History

Every run is logged to `<repo>/.ralph/runs/<runId>.jsonl`, and the History tab is built from those logs. Nothing is re-run.

- **Search and filters:** free text (change, run id or task title), Change, Kind, Status, Model and a From/To date range (inclusive, your local dates). Filters and sort order are remembered per repository in this browser.
- **Sorting and pages:** click Started, Duration or Cost to sort (again to reverse); 50 runs per page with Prev/Next.
- **Stats** for the current filter: success rate (completed out of runs that ended), average cost per completed task, number of runs, and cost by model. The cost totals (today / last 7 days / all time) cover all runs; with a Change filter, "This change" shows that change's total.
- **Run detail:** the cost, attempts, duration and tokens per task, every validator failure (marked "Output truncated" when the output was cut), the reviewer verdicts, and the full output replay.
- **Tokens** come from the `usage` numbers on Claude's result line when the installed CLI reports them; when it doesn't, tokens are simply not shown (never as 0). Reviewer tokens count in the run total, not in a task's.
- **Export** the current filter as CSV (one row per task) or JSON.
- **Delete run** removes only that run's log and saved state, after a confirmation; branches, commits and review sessions are not touched.

| Endpoint | What it does |
| --- | --- |
| `GET /api/history` | `?q=&change=&kind=&status=&model=&from=&to=&sort=cost:desc&limit=50&offset=0` → `{ runs, totals, totalCount, matchCostUsd }`. Without parameters: the newest 50 runs. 400 for a bad date, sort, kind or a limit above 200. |
| `GET /api/history/stats` | The same filters → success rate, average cost per task, average duration, totals by model, change and status. |
| `GET /api/history/export` | `?format=csv\|json` plus the filters → a file download. |
| `DELETE /api/runs/:id` | Deletes the run's log and state file (404 when unknown, 409 while it is the active run). |

## Commit with AI

When the repository has uncommitted changes, Overview shows **Commit with AI**. It works in two steps, and nothing is committed until you click **Commit**:

1. **Generate message** (read-only): tick the files to include, then one short Claude call writes a Conventional Commits message (`type(scope): subject`, at most 72 characters, plus 2–6 bullets) from their diff. Edit it freely, or **Regenerate**. The dialog shows the cost of the call (budget $0.50; if Claude runs over it after writing the message, the message is still used), and the call appears in History as a `commit-message` run.
2. **Commit**: stages exactly the ticked files and commits only them, with your git hooks running. If a hook fails, its output is shown and nothing is committed.

**Never sent to Claude:** files that may contain secrets (`.env*`, `*.pem`, `*.key`, `id_rsa*`, `credentials*.json`). They're listed as "excluded from AI preview" and unchecked; tick one only if you really mean to commit it. Lockfiles and binary files appear only by name in the summary, and the diff is cut at 8,000 characters. `.ralph/` and ignored files are never listed.

**Model:** the dialog's model picker (remembered per repo), then `commitModel` in Settings / `.ralph/config.json`, then Claude Code's default. The dialog says which one it used. The call has no tools and runs with `--permission-mode default`, so it can only read the diff it is given. The reviewer agent runs with `--permission-mode default` too, since it only reads files.

**Cost.** A plain `claude -p` call also sends Claude Code's own system prompt plus every built-in tool and every MCP server tool you have configured, often 40,000+ tokens before the diff. The commit-message call skips all of that (`--tools "" --strict-mcp-config --system-prompt …`), so it sends about 4,000 tokens. Measured on an 8,000-character diff: **$0.036 with Claude Code's default model (was $0.21), $0.0009 with Haiku (was $0.0074)**. For the cheapest commits, pick Haiku in the dialog or set `"commitModel": "haiku"`.

Commit with AI is refused while a run is active, on a detached HEAD, on a `ralph/…` review branch (finish or merge the review first), and in a repository with no commits (use **Initialize git** instead). If git has no name or email set, the dialog warns that the commit will be authored by `Ralph GUI <ralph-gui@localhost>`.

| Endpoint | What it does |
| --- | --- |
| `GET /api/git/status` | Branch, uncommitted files with their status, and which are excluded. |
| `POST /api/git/commit/preview` | `{ files?, model? }` → the generated `message`, `excluded`, `diffStat`, `model`, `modelSource`, `costUsd`. Never commits. |
| `POST /api/git/commit` | `{ message, files }` → `{ commit }`. Never calls Claude; 400 with the hook output when a hook fails. |

## Implement modes

| Mode                 | What happens per selected task                                                                                                                                                                                                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Single pass**      | One Claude run, then all validators once. Pass → the box is ticked. Fail → the task is marked `failed` and the run moves on to the next task. No retries.                                                                                                                                              |
| **Loop until green** | Claude run → validators, repeated with the failing validator output (last 4,000 chars) fed back into the prompt, until everything passes (tick, next task) or `maxAttemptsPerTask` is reached. Then the task is `blocked` and the whole run stops, so later tasks never build on a broken one. |

Tasks run in file order, one Claude process at a time. After every attempt, any checkbox Claude changed in `tasks.md` is reverted; other edits are kept.

**Keeping costs down.** Claude is told to run only the single most relevant test for the files it changed; the runner runs the full validator list (typecheck, tests, lint, build) after Claude finishes. With `failFastValidators` (default on), an implement attempt stops at the first failing validator, so a broken typecheck doesn't also pay for a full test run. The Validate tab and Archive always run every validator. Prompts also ask Claude to be terse (no summaries or preamble).

The run also stops when the summed cost (`total_cost_usd` from each Claude result) reaches `runBudgetUsd` (status `budget_exceeded`), or when you press **Stop** (it asks first), which kills the Claude process tree (`taskkill /T /F` on Windows). A stopped run cannot be resumed; use **Pause** for that.

## Working with tasks and prompts

**Edit tasks on Implement.** Click ▸ next to a task to see its details, then:
- **Edit** its title and body (including the `**Files:**` and `**After:**` hints);
- move it **Up** or **Down** within its section;
- **Delete** it, after a confirmation (and a second one that names the tasks whose `After:` hint points at it).

**Add task** appends an open task to the chosen section with the next id (`2.3` → `2.4`; an empty section `3` gets `3.1`). Only the edited lines of `tasks.md` change; line endings and everything else stay as they are. Editing is disabled while a run is active. Done tasks and tasks in a pending review can't be deleted. Warnings (an `After:` hint that names a missing task, or a task placed before the one it depends on) are shown but never block.

**View prompt** (on Plan, Implement and the Review retry form) shows the exact prompt Claude would receive for the first attempt, built by the same code the runner uses, with a **Copy** button. Esc closes it.

**Extra instruction (this run only)** on Implement is added to every prompt of the next run under "Extra instructions for this run". It's never written to `tasks.md` unless you click **Save to task**, which adds it as a `**Note:**` line to the expanded task (or the first selected one). It's kept when a paused run resumes.

**Run finished signals.** While a run is active the browser tab title is "▶ Running… — Ralph GUI"; when it ends it shows "✓ Done" or "✗ <status>" until you look at the tab again. Turn on **Notify when a run finishes** in Settings (stored in this browser, off by default) to get a browser notification when a run ends while the tab is in the background.

**Theme and shortcuts.** The header has a Light / Dark / System theme switch (remembered in this browser). **Ctrl+Enter** (⌘+Enter on macOS) clicks Run on Implement or Create plan on Plan, and **Esc** closes the open dialog. Shortcuts are ignored while you type in a field. **Shortcuts** in the header lists them.

**Previews.** After a plan run, Plan summarizes the new change (the start of the proposal, the task count, the spec files) with an **Open in editor** button. The Archive dialog lists the spec changes the archive would make (ADDED / MODIFIED / REMOVED per requirement), or why the merge would fail, before you click Archive.

| Endpoint | What it does |
| --- | --- |
| `PATCH /api/changes/:name/tasks/:taskId` | `{ title?, body? }`: edit a task. |
| `POST /api/changes/:name/tasks` | `{ title, body?, section? }` → 201 with the new task (next id in the section). |
| `DELETE /api/changes/:name/tasks/:taskId` | Delete an open task (400 for done tasks or tasks in a pending review). |
| `POST /api/changes/:name/tasks/:taskId/move` | `{ direction: "up" \| "down" }`. |
| `POST /api/plan/preview` | `{ idea }` → `{ prompt }`. |
| `POST /api/runs/preview` | `{ change, taskIds, extraInstructions?, reviewerNote? }` → `{ prompt, taskId }` (the first selected open task). |
| `POST /api/changes/:name/archive/preview` | The archive's spec merge as `{ log }` (or `{ error }`), writing nothing. |

All task endpoints answer 409 while a run is active and return `{ tasks, warnings }`. `POST /api/runs` also accepts `extraInstructions` (at most 4,000 characters).

## Pause and resume

Implement runs can be paused and resumed later, even after closing Ralph GUI.

- **Pause** (no confirmation): the attempt in flight finishes, including its validators, reviewer and commit; no new attempt or task starts. The screen shows "Pausing after the current attempt…". A task that is waiting for a retry is rolled back to the last good commit, keeping its attempt count and the last failure output for the next attempt.
- **Pause now**: kills the running Claude like Stop. That attempt is discarded and **not counted**. Parallel runs remove the unfinished tasks' worktrees; resume creates fresh ones from the run branch.
- **Resume** keeps the same run id and log, the same review branch, the money already spent (the remaining budget is shown), the attempts used per task and the last failure output. Done tasks never run again, and tasks that depend on a failed one stay skipped. The limits, validators and tools are the ones the run started with, even if you changed Settings meanwhile.
- **Resume refuses** (and changes nothing) when the run branch is gone or has new commits, `tasks.md` changed beyond its checkboxes, the change folder is gone, the config is invalid, the working tree has uncommitted changes, or another run is active. Start a new run instead, or clean up and try again.
- **Crashes:** a run still marked running when Ralph GUI starts becomes **interrupted**. Nothing is ever resumed automatically; Overview shows a banner with **Resume** and **Discard**. The cost of the attempt that was running at the crash may be missing.
- **Discard** deletes only the saved state (`.ralph/runs/<id>.state.json`). The log, the commits and the review branch stay; discard the branch in the Review tab if you don't want it.

Plan, Validate and Archive runs cannot be paused (they're a single step).

| Endpoint | What it does |
| --- | --- |
| `POST /api/runs/:id/pause` | Body `{ "now": true }` for Pause now. 400 for non-implement runs, 409 if not running. |
| `POST /api/runs/:id/resume` | 202 with the same `runId`; 400 with the reason when resume is refused, 409 when another run is active. |
| `GET /api/runs/:id/state` | The saved run state. |
| `POST /api/runs/:id/discard` | Deletes the state file of a paused or interrupted run. |
| `GET /api/runs/resumable` | Paused and interrupted runs with their remaining budget and attempts left per task. |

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

## Parallel agents

Set **Agents** on the Implement screen to 2-4 to run that many selected tasks at the same time (started in file order). It needs a git repository with branch isolation.

- **Isolation:** each task gets its own git worktree under `~/.ralph-gui/worktrees/...` (outside your repo), created from the run branch when the task starts. Claude and the validators run there, so agents never touch each other's files. Retries after failing validators continue in the same worktree.
- **Dependencies:** `worktreeSetup` in `.ralph/config.json`. `"link"` (default) links your repo's `node_modules` into each worktree (a junction on Windows; it is never committed, and removing a worktree never touches your real `node_modules`). `"none"` does nothing, and any other string is a setup command run in each worktree, e.g. `"npm ci"`.
- **Scheduling hints:** tasks can say which files they touch and which tasks they need first. The Plan step writes these for you:

  ```markdown
  - [ ] 2.1 Style the hero
    - **Implementation:** …
    - **Files:** site/styles.css, site/index.html
    - **After:** 1.1
  ```

  Two tasks whose `Files:` overlap (same path, or a folder ending in `/` that contains the other) never run at the same time, and a later independent task starts ahead of one that is waiting. A task with `After:` starts only when those tasks are done; if one of them fails, it ends `skipped` without spending anything. Tasks without hints run in parallel as before. The task list shows `waiting` (hover for the reason) and a "Running: n of N agents" counter.
- **Landing:** a finished task is cherry-picked onto the run branch, one at a time, then its `tasks.md` tick is added, so you still get exactly one commit per task in the Review tab.
- **Conflicts:** if a task conflicts with one that landed first, Ralph puts its earlier work on top of the newer code and asks Claude to resolve only the conflicting files ("Resolving conflict for 1.2 (retry 1 of 3)"), instead of redoing the task. Conflicts do **not** use up attempts; they have their own limit, `maxConflictRetries` (default 3). A task that runs out ends `conflict`, which never stops the run. Leftover conflict markers are never committed.
- **Limits:** one shared run budget (each call gets at most `remaining / agents`), a blocked task stops new tasks from starting, and **Stop** stops every agent.
- **Output:** with several tasks running, each line is prefixed with `[task id]`, and **Show** filters the output to one task.

Parallel runs help most for independent tasks. If nearly every task edits the same file (say, one stylesheet), hints will make them run one by one anyway; keep Agents at 1 there. Tests that share fixed ports, files or databases may clash when run at the same time; keep Agents at 1 for those too.

## Reviewer agent

Validators prove the code builds and the tests pass, not that the task does what the spec asks. Turn on the **reviewer** (Settings, or `"reviewer"` in `.ralph/config.json`) and, after a task's validators pass, a second Claude with **read-only tools** (`Read`, `Glob`, `Grep`) checks the task's diff against the task text and the spec scenarios and answers with a JSON verdict.

| `reviewer` | Effect |
| --- | --- |
| `"off"` (default) | No reviewer. |
| `"advisory"` | Verdict and findings are shown in the output and stored on the task in the Review tab, never blocking. |
| `"blocking"` | `changes_requested` with a **high** or **medium** finding counts as a failed attempt: Loop mode retries with the findings in the prompt, Single pass marks the task `failed`. Low-only findings and unreadable answers never block. |

The reviewer sees at most 15,000 characters of diff. When the task has `Files:` hints, only those files' sections of the diff are shown, and the other changed files are listed by name for the reviewer to `Read` if needed. The reviewer loads only its three read tools and none of your MCP servers (`--tools Read,Glob,Grep --strict-mcp-config`), which keeps each review to a few thousand tokens of overhead. The reviewer's cost counts toward `runBudgetUsd`; set `reviewerModel` (e.g. `"haiku"`) to use a cheaper model. It needs branch isolation (a git repo), because it reviews the task's diff; elsewhere it is skipped with a warning.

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
  "allowedTools": ["Read", "Edit", "Write", "Glob", "Grep", "Bash(npm run *)", "Bash(npm test*)", "Bash(npx vitest *)", "Bash(node --test*)"],
  "model": null,
  "maxAttemptsPerTask": 3,
  "runBudgetUsd": 5,
  "checkpointCommits": false,
  "isolation": "branch",
  "failFastValidators": true,
  "validators": [{ "id": "test", "command": "npm run test" }]
}
```

The `allowedTools` and `validators` shown are the Node defaults; other languages get their own (see **Supported languages**).

| Key                  | Meaning                                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allowedTools`       | Passed to Claude as `--allowedTools`. Plan runs always use file tools only (`Read`, `Write`, `Edit`, `Glob`, `Grep`), never a shell.                          |
| `model`              | Passed as `--model` when set (e.g. `"sonnet"`).                                                                                                               |
| `maxAttemptsPerTask` | Loop mode: attempts before a task is `blocked` (default 3).                                                                                                   |
| `failFastValidators` | Implement runs stop running validators at the first failure (default `true`). Validate and Archive always run all of them.                                    |
| `validatorTimeoutMs` | A validator running longer than this is killed and fails (default `600000`, 10 minutes).                                                                     |
| `loadMcpServers`     | Load your MCP servers in implement and plan runs (default `true`). Set `false` to save their tool definitions on every Claude call; the reviewer and commit messages never load them. |
| `retentionDays`      | **Prune old runs** deletes logs older than this many days (default `90`; `0` keeps everything). Never automatic.                                              |
| `runBudgetUsd`       | Max USD per run. Each Claude call also gets `--max-budget-usd` set to the remaining budget.                                                                   |
| `checkpointCommits`  | Only with `isolation: "none"`: when `true` and the repo is a git repo, `git add -A` + `git commit -m "ralph: <id> <title>"` after each passing task. (Branch mode always commits.) |
| `editor`             | Command for **Open in… → Editor** (default `code`). Must be a plain command name such as `cursor`; no arguments or paths. |
| `reviewer`           | `"off"` (default), `"advisory"` or `"blocking"`; see **Reviewer agent**. |
| `reviewerModel`      | Model for the reviewer (default: the run's model). |
| `commitModel`        | Model for **Commit with AI** (default: Claude Code's default). |
| `terminal`           | `false` disables the built-in Terminal tab for this repo (default `true`). |
| `maxConflictRetries` | Parallel agents: landing conflicts a task may resolve before it ends `conflict` (0-10, default 3). Separate from `maxAttemptsPerTask`. |
| `worktreeSetup`      | Parallel agents: `"link"` (default) links `node_modules` into each worktree (Node repos only), `"none"`, or a setup command such as `"npm ci"` or `"pip install -e ."`. |
| `language`           | `node`, `python`, `go`, `rust`, `php` or `java`: overrides detection (validators and default tools follow it). Omit for automatic detection. |
| `isolation`          | `"branch"` (default): run on a `ralph/<id>` branch with per-task commits and the Review tab. `"none"`: edit the working tree in place, with no undo.                       |
| `validators`         | Commands that must exit 0. If omitted, detected for the project language (see **Supported languages**); for Node, the `package.json` scripts `typecheck`, `test`, `lint`, `build` (in that order). |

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
npm run test:coverage           # the same, with coverage of src/core and src/server (fails below the floor)
npm run test:e2e                # build, then Playwright + Chromium against the real app with a fake Claude
npm run lint
npm run build                   # tsc → dist/, vite → dist/web
```

- **Coverage floor:** lines 70%, functions 70%, branches 60% for `src/core/**` and `src/server/**` (the web UI is tested but not measured yet). Today it's about 94% / 93% / 84%.
- **End-to-end:** `tests/e2e/` covers the happy path (initialize → plan → implement → review → merge), pause and resume, History, and a failing validator. They never run the real `claude`. First run: `npx playwright install chromium`. See `tests/e2e/README.md`.
- **CI** (`.github/workflows/ci.yml`) runs typecheck, lint, tests with coverage and the build on Node 22 and 24, then the end-to-end tests, on every push to `main` and every pull request. Developing and testing needs Node 22.12 or newer (Vitest 5 and jsdom require it).
- **Performance smoke tests** check that 500 tasks parse, 10,000 events summarize and Implement renders 200 tasks, each in under a second.

### Reliability

- **Hanging validators:** each validator gets `validatorTimeoutMs` (default 10 minutes). After that its process tree is killed and it fails with "Timed out after …ms", instead of hanging the run.
- **Health:** `GET /api/health` → `{ ok, version, claude: "ok" | "missing" }` (no workspace needed).
- **Leftover worktrees:** at start, Ralph removes worktrees left by a server that was killed mid-run (never those of paused or interrupted runs). **Settings → Prune orphan worktrees** does the same on demand (`POST /api/worktrees/prune`; 409 while a run is active).
- **Old logs:** **Settings → Prune old runs** deletes run logs older than `retentionDays` (default 90; `0` keeps everything). Paused and interrupted runs are always kept, and nothing is deleted on a timer (`POST /api/runs/prune`).
- **Request limits:** JSON bodies are limited to 1 MB (5 MB for saving change files); larger ones get 413.
- **Big outputs:** diffs and run logs over 2 MB are cut in the UI with "Output truncated — download the full log/diff" (`?raw=1` downloads them whole).
- **Dropped connections:** a run's live output reconnects once by itself, from the last event it received. If that fails too, the page shows "Connection lost" with a **Reconnect** button.

Layout: `src/core/` (pure logic: workspace, tasks.md, config, Claude process, prompts, runner), `src/server/` (Hono API + SSE), `web/` (React UI), `bin/ralph-gui.ts` (CLI).
