# reviewer Specification

## Purpose
An optional read-only second agent that reviews each passing task against its spec before it is committed.

_Introduced by change `add-reviewer-agent` (archived 2026-12-02)._ _Updated by `ai-commit` (2026-12-03)._ _Updated by `token-quick-wins` (2026-12-03)._

## Requirements

### Requirement: Reviewer invocation
`buildReviewerArgs(prompt, { model?, maxBudgetUsd })` MUST produce Claude args with `--allowedTools Read Glob Grep` only (no `Write`, `Edit` or `Bash`), `--permission-mode` `default` (so nothing outside those tools can run), only those tools loaded (`--tools Read,Glob,Grep`) and no MCP servers (`--strict-mcp-config`), and `--model` when a model is given. `buildReviewerPrompt({ change, task, specPaths, diff })` SHALL include the task id/title/body, every spec path, the diff, the instruction to judge only against the task and the spec scenarios, and the exact JSON answer format. The diff SHALL be at most 15,000 characters. When the task has `Files:` hints, only the per-file sections of the diff whose path overlaps a hinted path SHALL be included, and the other changed files SHALL be listed by name under "Also changed (not shown)". When the diff is cut, the prompt SHALL say "diff truncated" and tell the reviewer to `Read` the listed files it needs.

#### Scenario: Read-only reviewer
- **WHEN** reviewer args are built with model `haiku` and budget 1.5
- **THEN** the `--allowedTools` values are exactly `Read`, `Glob`, `Grep`, and the args contain `--permission-mode default`, `--model haiku` and `--max-budget-usd 1.5`

#### Scenario: Long diff truncated
- **WHEN** the prompt is built with a diff of 100,000 characters for a task without `Files:` hints
- **THEN** the prompt contains the first 15,000 characters of the diff and the text "diff truncated"

#### Scenario: Diff focused on the task's files
- **GIVEN** a diff touching `site/styles.css`, `site/index.html` and `docs/notes.md`, and a task with `Files: site/styles.css`
- **WHEN** the reviewer prompt is built
- **THEN** it contains the `site/styles.css` section, does not contain the other two sections' hunks, and lists `site/index.html` and `docs/notes.md` under "Also changed (not shown)"

### Requirement: Verdict parsing
`parseVerdict(text)` MUST read the last fenced ```json block, or else the last `{...}` object containing `"verdict"`, from the reviewer's final text. It SHALL return `{ verdict: "approve" | "changes_requested", summary, findings: [{ severity: "high" | "medium" | "low", file?, line?, message }] }`, dropping findings with an unknown severity or no message. Anything unparseable SHALL return `{ verdict: "inconclusive", summary: <reason>, findings: [] }`.

#### Scenario: Fenced verdict
- **GIVEN** text with prose and then a ```json block holding `changes_requested` and findings of severity `high` and `bogus`
- **WHEN** it is parsed
- **THEN** the verdict is `changes_requested` with one `high` finding

#### Scenario: Garbage
- **WHEN** `"I think it looks fine"` is parsed
- **THEN** the verdict is `inconclusive`

### Requirement: Reviewer gate
When `config.reviewer` is not `"off"` and the run is in branch isolation, the runner MUST, after a task's validators pass in single-pass or loop mode:
1. Check the budget (≥ `runBudgetUsd` → `budget_exceeded`, with the task rolled back).
2. Stage the work (`git add -A`, excluding `.ralph/`) and take `git diff --cached <last good commit>`.
3. Run the reviewer with `reviewerModel` or else the run's model.
4. Add its cost to the run total, and emit `review_result { taskId, attempt, verdict, summary, findings, costUsd }`.

In `"blocking"` mode, `changes_requested` with at least one `high` or `medium` finding SHALL be treated as a failed attempt: loop mode retries with a `## Reviewer findings` section in the next prompt (and becomes `blocked` at `maxAttemptsPerTask`), and single-pass marks the task `failed`. Both roll back as usual. Otherwise (approve, low-only findings, inconclusive, or `"advisory"`), the task is ticked and committed as before, with the verdict stored on the task's review session entry as `review`. When not in branch isolation, the reviewer SHALL be skipped with one warning `log` event per run.

#### Scenario: Blocking reviewer causes a retry
- **GIVEN** `reviewer: "blocking"`, loop mode, passing validators, and a fake reviewer that answers `changes_requested` (one `high` finding "missing scenario X") on attempt 1 and `approve` on attempt 2
- **WHEN** the run finishes
- **THEN** the implementer was spawned twice, its second prompt contains "## Reviewer findings" and "missing scenario X", the task is `done`, and its review session entry has `review.verdict: "approve"`

#### Scenario: Advisory never blocks
- **GIVEN** `reviewer: "advisory"` and a reviewer that always answers `changes_requested` with a `high` finding
- **WHEN** a single-pass run finishes
- **THEN** the task is `done` and a `review_result` with `changes_requested` was emitted

#### Scenario: Low findings and inconclusive do not block
- **GIVEN** `reviewer: "blocking"` and, in two runs, a reviewer answering `changes_requested` with only `low` findings, then one answering garbage
- **WHEN** the single-pass runs finish
- **THEN** both tasks are `done`

#### Scenario: Reviewer cost counts toward the budget
- **GIVEN** `runBudgetUsd` 1, implementer cost 0.4 and reviewer cost 0.7 per call, and `reviewer: "blocking"` always requesting changes (one `high` finding), in loop mode
- **WHEN** the run finishes
- **THEN** its status is `budget_exceeded`, the implementer ran once, and `totalCostUsd` is 1.1

#### Scenario: Skipped without branch isolation
- **GIVEN** `reviewer: "blocking"` in a folder that is not a git repo
- **WHEN** a single-pass run on two tasks finishes
- **THEN** no reviewer was spawned, both tasks were judged by validators only, and exactly one warning log mentions the reviewer
