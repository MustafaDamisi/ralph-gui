# runner (delta for token-context-pruning)

## ADDED Requirements

### Requirement: Relevant context only
The implement prompt MUST list only the spec deltas whose text mentions one of the task's `Files:` paths or whose requirement names share a significant word (at least 4 letters, not in the stop-word list) with the task title, always including the proposal, and SHALL include the task's own `tasks.md` block instead of pointing at the whole `tasks.md`. When no spec matches, it SHALL list all specs and log "No spec matched task <id>; sending all specs."

#### Scenario: One domain of three
- **GIVEN** a change with spec domains `api`, `ui` and `history`, and task "Add history filters" with `Files: src/core/history.ts`
- **WHEN** its implement prompt is built
- **THEN** it lists `specs/history/spec.md`, not the other two, plus the proposal

#### Scenario: Fallback to all
- **GIVEN** a task whose title and files match no spec
- **WHEN** its prompt is built
- **THEN** all three spec paths are listed and the warning was logged

### Requirement: Stop on repeated failure
The runner MUST compute a failure signature for each failed attempt (the sorted failing validator ids plus the first 200 characters of each output, after removing timestamps, durations like "123ms", absolute paths and hex ids of 7 or more characters). When two consecutive failed attempts of a task have the same signature, the task SHALL end `blocked` with the log line "Same failure twice — stopping, needs a human note or a different approach."

#### Scenario: Identical failure twice
- **GIVEN** loop mode with `maxAttemptsPerTask` 5 and a validator that always fails with "Expected 3, got 2 (12ms) at C:\x\y.test.ts"
- **WHEN** the task runs
- **THEN** Claude was spawned exactly 2 times and the task is `blocked` with that log line

#### Scenario: Different failures keep going
- **GIVEN** a validator that fails with a different message each time and passes on the third attempt
- **WHEN** the task runs
- **THEN** the task is `done` after 3 attempts

### Requirement: Inline small files
When a task's `Files:` hints name at most 3 existing files, each under 200 lines, totaling at most 10,000 characters, the implement prompt MUST include each file's current contents in a fenced block headed by its path (read fresh on every attempt). Otherwise only the paths are listed.

#### Scenario: Small files inlined
- **GIVEN** a task with `Files: src/a.ts, src/b.ts` (20 and 30 lines)
- **WHEN** its prompt is built
- **THEN** it contains both files' contents under their paths

#### Scenario: Too big stays a path
- **GIVEN** a task whose single file has 500 lines
- **WHEN** its prompt is built
- **THEN** the file's contents are not in the prompt, but its path is

### Requirement: Shared spec digest for parallel agents
With `agents > 1`, the runner MUST build once per run a digest of the relevant specs (for each relevant domain, its requirement names and their scenario names) and include it in every agent's implement prompt under "Spec summary". The full spec paths SHALL remain listed for `Read`.

#### Scenario: Digest built once
- **GIVEN** a parallel run with 3 tasks of the same change
- **WHEN** the agents start
- **THEN** the spec-index parser ran once for the run, and each prompt contains the same "Spec summary" block

### Requirement: Reviewer only when it matters
The config MUST accept `reviewerWhen` (`"always"` by default, or `"non-trivial"`). With `"non-trivial"`, the reviewer SHALL be skipped when the staged diff changes fewer than 50 lines and touches no test file, or when the task title contains "docs" or "chore". Each skip SHALL emit `review_result` with verdict `skipped`, and the Review tab SHALL show "Reviewer skipped (trivial change)".

#### Scenario: Trivial diff skipped
- **GIVEN** `reviewer: "blocking"`, `reviewerWhen: "non-trivial"`, and a task changing 10 lines of `src/a.ts`
- **WHEN** its validators pass
- **THEN** no reviewer Claude call was made, a `review_result` with verdict `skipped` was emitted, and the task is `done`

### Requirement: Scoped shell per task
The config MUST accept `restrictToolsPerTask` (default `false`). When it's true and a task has `Files:` hints, that task's `--allowedTools` SHALL replace its `Bash(...)` entries with test-runner commands on the hinted test files for the effective language (for Node, `Bash(npx vitest run <file>)` per hinted test file), keeping all non-Bash tools.

#### Scenario: Restricted for one task
- **GIVEN** `restrictToolsPerTask: true` and a Node task with `Files: src/a.ts, tests/a.test.ts`
- **WHEN** its args are built
- **THEN** the only Bash entry is `Bash(npx vitest run tests/a.test.ts)`, and `Read`, `Edit` and `Write` are still present
