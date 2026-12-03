# runner Specification

## Purpose
Running Claude Code headless for implement runs (single pass and loop), with budget, stop, run logs and optional checkpoint commits.

_Introduced by change `build-ralph-gui` (archived 2026-12-02)._ _Updated by `ai-commit` (2026-12-03)._ _Updated by `pause-resume` (2026-12-03)._ _Updated by `token-quick-wins` (2026-12-03)._ _Updated by `add-reviewer-agent` (2026-12-02)._ _Updated by `add-quick-actions` (2026-12-02)._ _Updated by `add-review-and-undo` (2026-12-02)._

## Requirements

### Requirement: Claude invocation
The system MUST build the Claude CLI arguments as: `-p <prompt> --output-format stream-json --verbose --permission-mode <mode> --allowedTools <each configured tool>`, plus `--model <model>` when configured and `--max-budget-usd <remaining run budget>` always. `<mode>` SHALL be `acceptEdits` for runs that edit files (implement, plan, conflict resolution) and `default` for read-only runs (reviewer, commit message). `--allowedTools` SHALL be omitted when the list is empty. Optional `--tools <list>` (built-in tools to load), `--strict-mcp-config` (no MCP servers) and `--system-prompt <text>` SHALL be added only when a call asks for them: the commit-message and reviewer calls always do, implement and plan calls add `--strict-mcp-config` only when `loadMcpServers` is `false`. The process SHALL run with `cwd` set to the workspace root. Only `src/core/claude.ts` MAY spawn the process, and it SHALL accept an injected spawn function.

#### Scenario: Args built from config
- **GIVEN** config with `allowedTools: ["Read","Edit"]`, `model: "sonnet"` and a remaining budget of 3.5
- **WHEN** the args are built for prompt "P"
- **THEN** they equal `["-p","P","--output-format","stream-json","--verbose","--permission-mode","acceptEdits","--allowedTools","Read","Edit","--model","sonnet","--max-budget-usd","3.5"]`

#### Scenario: Never bypasses permissions
- **WHEN** args are built for any valid config and either permission mode
- **THEN** they never contain "bypassPermissions" or "--dangerously-skip-permissions"

#### Scenario: Read-only mode
- **WHEN** args are built with `permissionMode: "default"` and no tools
- **THEN** they contain `--permission-mode default` and no `--allowedTools`

### Requirement: Stream parsing
The system MUST parse Claude's stdout line by line as JSON. Lines with `type: "assistant"` SHALL emit `log` events with the text content. A line with `type: "result"` SHALL emit a `result` event carrying `total_cost_usd` (default 0) and `is_error`. Lines that are not valid JSON SHALL emit `log` events with the raw text and SHALL NOT crash the run.

#### Scenario: Cost captured
- **GIVEN** a fake process that prints an assistant line with text "hi" and then `{"type":"result","total_cost_usd":0.42,"is_error":false}`
- **WHEN** the attempt finishes
- **THEN** a `log` event with "hi" was emitted and the attempt cost is 0.42

#### Scenario: Garbage line
- **GIVEN** the fake process prints `not json`
- **WHEN** it is parsed
- **THEN** a `log` event with "not json" is emitted and the run continues

### Requirement: Prompt contents
The implement prompt MUST include: the change name, the task id/title/body, the paths of the change's `proposal.md` and spec deltas, the instruction "Do NOT edit checkboxes in tasks.md", and the list of validator commands. On a retry, it SHALL also include the failing validators' names and the last 4000 characters of their output. When the run was started from a review retry, it SHALL include a `## Reviewer note` section with the note verbatim, on every attempt.

#### Scenario: First attempt
- **WHEN** the prompt for task 2.1 is built on attempt 1
- **THEN** it contains "2.1", the task body, "Do NOT edit checkboxes in tasks.md" and each validator command
- **AND** it does not contain "Previous attempt failed" or "Reviewer note"

#### Scenario: Retry includes failures
- **GIVEN** attempt 1 failed `test` with output ending in "Expected 3, got 2"
- **WHEN** the attempt 2 prompt is built
- **THEN** it contains "Previous attempt failed", "test" and "Expected 3, got 2"

#### Scenario: Reviewer note
- **WHEN** a prompt is built with `reviewerNote: "use a Map"`
- **THEN** it contains "## Reviewer note" and "use a Map"

### Requirement: Single-pass mode
In `single` mode, for each selected open task in order, the runner MUST run Claude once, restore checkboxes, then run the validators once (stopping at the first failing validator when `failFastValidators` is on). If all that ran pass and none was skipped, it SHALL tick the task; otherwise it SHALL mark the task `failed` and continue to the next selected task. It SHALL NOT retry.

#### Scenario: One attempt only
- **GIVEN** a fake Claude and a validator that always fails
- **WHEN** a single-pass run on one task finishes
- **THEN** Claude was spawned exactly once, the task status is `failed`, and its checkbox is still open

#### Scenario: Pass ticks the box
- **GIVEN** validators that pass
- **WHEN** a single-pass run on task 1.2 finishes
- **THEN** task 1.2 is `done` and `tasks.md` shows `- [x] 1.2`

### Requirement: Loop mode
In `loop` mode, for each selected open task in order, the runner MUST repeat (Claude attempt → restore checkboxes → validators) until all validators pass (then tick the task and move on) or attempts reach `maxAttemptsPerTask` (then mark it `blocked` and stop the whole run). Tasks SHALL run in file order, and later tasks SHALL NOT start while an earlier selected task is blocked.

#### Scenario: Passes on third attempt
- **GIVEN** `maxAttemptsPerTask` 5 and a validator that fails twice, then passes
- **WHEN** a loop run on one task finishes
- **THEN** Claude was spawned 3 times and the task is `done`

#### Scenario: Blocked stops the run
- **GIVEN** `maxAttemptsPerTask` 2, tasks 1.1 and 1.2 selected, and a validator that always fails
- **WHEN** the loop run finishes
- **THEN** 1.1 is `blocked` after 2 attempts, 1.2 was never attempted, and the run status is `blocked`

### Requirement: Budget and stop
The runner MUST add each attempt's cost to a run total and SHALL stop with status `budget_exceeded` before starting an attempt when the total is ≥ `runBudgetUsd`. A `stop()` call MUST kill the running Claude process tree (on win32 via `taskkill /PID <pid> /T /F`), skip remaining work, and end with status `stopped`.

#### Scenario: Budget reached
- **GIVEN** `runBudgetUsd` 1 and a fake Claude reporting cost 0.6 per attempt with always-failing validators in loop mode
- **WHEN** the run finishes
- **THEN** Claude was spawned exactly 2 times and the run status is `budget_exceeded`

#### Scenario: User stop
- **GIVEN** a fake Claude that never exits
- **WHEN** `stop()` is called during the attempt
- **THEN** the kill function was called with that process, and the run status is `stopped`

#### Scenario: Windows kill command
- **WHEN** the kill command is chosen for pid 123 on platform `win32`
- **THEN** it is `taskkill` with args `["/PID","123","/T","/F"]`

### Requirement: Run log
Every runner event MUST be appended as one JSON line to `<root>/.ralph/runs/<runId>.jsonl`, and the runner SHALL emit the same events to subscribers. Event types SHALL include `run_started`, `task_started`, `attempt_started`, `log`, `validator_result`, `task_finished` and `run_finished`.

#### Scenario: Log file written
- **WHEN** a single-pass run on one task finishes
- **THEN** the run's `.jsonl` file exists, every line parses as JSON, the first line is `run_started` and the last is `run_finished`

### Requirement: Optional checkpoint commits
When `checkpointCommits` is true, isolation is `"none"`, and the workspace is a git repo, the runner MUST run `git add -A` and `git commit -m "ralph: <task id> <title>"` after ticking a task. When false, it SHALL NOT run any git command in `"none"` mode. In branch mode, `checkpointCommits` is ignored, because every passing task is always committed to the run branch (see isolation: One commit per passing task).

#### Scenario: Off by default
- **GIVEN** default config with `isolation: "none"` and an injected command runner spy
- **WHEN** a task passes
- **THEN** the spy received no command starting with `git`

#### Scenario: Ignored in branch mode
- **GIVEN** branch mode and `checkpointCommits: false`
- **WHEN** a task passes
- **THEN** the run branch still gains exactly one commit for that task

### Requirement: Per-run model
Implement, plan and retry runs MUST accept an optional `model` that overrides `config.model` for that run only: it SHALL be passed as `--model` on every Claude call of the run and recorded as `model` in `run_started`. When neither is set, no `--model` is passed and `run_started` has no `model`. A model id MUST match `^[A-Za-z0-9._:\[\]-]+$` (aliases such as `opus`, `sonnet`, `haiku`, or full ids); anything else is rejected before the run starts. The run history SHALL include `model` in each run summary.

#### Scenario: Override for one run
- **GIVEN** config `model: "sonnet"`
- **WHEN** an implement run is started with `model: "haiku"`
- **THEN** the fake Claude's args contain `--model haiku`, `run_started.model` is `haiku`, and the next run without `model` uses `sonnet` again

#### Scenario: Plan run uses the override
- **WHEN** a plan run is started with `model: "opus"`
- **THEN** its args contain `--model opus` and still no `Bash` tool

#### Scenario: History shows the model
- **GIVEN** a finished run started with `model: "haiku"`
- **WHEN** history is read
- **THEN** its summary has `model: "haiku"`

### Requirement: Result text captured
`runClaude`/`startClaude` MUST return the final `result` text of the stream (the `result` field of the `type: "result"` line) as `text` in the Claude result, or `undefined` when there is none.

#### Scenario: Text returned
- **GIVEN** a fake process that prints `{"type":"result","total_cost_usd":0.1,"is_error":false,"result":"final answer"}`
- **WHEN** the run finishes
- **THEN** the result's `text` is `final answer`

### Requirement: Fail-fast validators
`runValidators(validators, { failFast })` MUST stop after the first validator that fails and return only the results of the validators that ran. Implement runs (sequential and parallel) SHALL pass `failFast: config.failFastValidators`. Validate runs and archive runs SHALL always run every validator.

#### Scenario: Stops at the first failure
- **GIVEN** validators `typecheck` (fails), `test`, `lint`
- **WHEN** an implement attempt runs them with `failFastValidators` on
- **THEN** only `typecheck` was executed and exactly one `validator_result` was emitted for that attempt

#### Scenario: Validate tab runs everything
- **GIVEN** the same validators
- **WHEN** a validate run finishes
- **THEN** all three were executed

#### Scenario: Opt out
- **GIVEN** `failFastValidators: false`
- **WHEN** an implement attempt runs the same validators
- **THEN** all three were executed

### Requirement: Runner runs the validators
The implement prompt MUST NOT ask Claude to run the configured validators. It SHALL list them under a heading stating that the runner runs them after Claude finishes, and SHALL contain the instruction "Run ONLY the single most relevant test for the files you changed. Do NOT run the full test suite, typecheck, lint, or build — the runner runs those after you finish."

#### Scenario: No self-validation
- **WHEN** an implement prompt is built with validators `npm run test` and `npm run build`
- **THEN** it contains both commands and "Do NOT run the full test suite", and does not contain "Run them yourself"

### Requirement: Terse prompts
Implement, conflict-resolution, plan and reviewer prompts MUST each contain the exact line: "Be terse. Do not explain your changes, do not write a summary, do not add preamble. Output code and test changes only, plus at most 3 lines if a decision needs explaining." (The reviewer variant keeps its JSON answer format, which takes precedence over "code and test changes only".)

#### Scenario: Every prompt is terse
- **WHEN** an implement prompt, a conflict prompt, a plan prompt and a reviewer prompt are built
- **THEN** each contains "Be terse. Do not explain your changes"

### Requirement: Pause
`ImplementRun.pause(now = false)` MUST:
- **Graceful (`now: false`):** let the Claude attempt in flight finish (including validators, reviewer gate and landing), start no new attempt or task, and end the run with status `paused`, emitting `run_paused { status: "paused", totalCostUsd }`.
- **Immediate (`now: true`):** kill every live Claude process tree. The killed attempt SHALL NOT count toward `attempts` unless its validators had already failed.

In both cases, a task that is not done SHALL be rolled back to the last good commit (sequential) or have its worktree removed (parallel), and its attempts and last failure output SHALL be saved in the state file. Plan, validate and archive runs SHALL NOT support pause.

#### Scenario: Graceful pause between tasks
- **GIVEN** a sequential loop run on tasks 1.1, 1.2 and 1.3 with a fake Claude that waits until released
- **WHEN** pause is requested while 1.1 runs, and then 1.1's Claude is released and passes
- **THEN** 1.1 is `done`, 1.2 never started, the run status is `paused`, and the state file has `taskStatus["1.1"] = "done"`

#### Scenario: Pause now does not use an attempt
- **GIVEN** a loop run whose Claude never exits, on attempt 2 of task 1.1
- **WHEN** `pause(true)` is called
- **THEN** the kill function was called, the run is `paused`, the state file has `attempts["1.1"] = 1`, and `git status` is clean

### Requirement: Resume
`resumeRunner(state, deps)` MUST build an implement run with the same run id that:
- appends to the same log and emits `run_resumed { status: "running" }`;
- continues from `totalCostUsd` (remaining budget = `configSnapshot.runBudgetUsd − totalCostUsd`), the saved `attempts`/`conflicts` and the last failure feedback;
- never re-runs `done` tasks, keeps dependents of failed tasks skipped, uses `configSnapshot` for limits and validators;
- re-attaches to the review session and branch, and in parallel runs recreates worktrees from the run branch HEAD.

#### Scenario: Resume skips done tasks and keeps budget and attempts
- **GIVEN** a paused run where 1.1 is `done`, 1.2 has used 2 of 3 attempts, `totalCostUsd` 1.2 and `runBudgetUsd` 5
- **WHEN** it is resumed
- **THEN** Claude is never started for 1.1, 1.2's next attempt is numbered 3 and its prompt contains the saved failure output, the first call's `--max-budget-usd` is 3.8, and the run ends `blocked` if attempt 3 fails

#### Scenario: Parallel resume recreates worktrees
- **GIVEN** a paused parallel run with 2 unfinished tasks
- **WHEN** it is resumed
- **THEN** each unfinished task runs in a fresh worktree at the run branch's current HEAD, and both land as one commit each

### Requirement: Resume preconditions
Resuming MUST be refused (no Claude started, nothing changed) with a message naming the reason when:
- the run branch is missing or its HEAD is not `lastGoodCommit`;
- `tasks.md`'s checkbox-normalized hash differs from `tasksHash`;
- the change folder is missing or `loadConfig` fails;
- the working tree has changes outside `.ralph/`;
- another run is active.

#### Scenario: tasks.md changed
- **GIVEN** a paused run, after which the user edits task 1.2's title in `tasks.md`
- **WHEN** resume is requested
- **THEN** it is refused with a message containing "tasks.md changed" and "start a new run"

#### Scenario: Branch moved
- **GIVEN** a paused run, after which the user commits to the run branch
- **WHEN** resume is requested
- **THEN** it is refused with a message containing "run branch moved"
