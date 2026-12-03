# reviewer (delta for ai-commit)

## MODIFIED Requirements

### Requirement: Reviewer invocation
`buildReviewerArgs(prompt, { model?, maxBudgetUsd })` MUST produce Claude args with `--allowedTools Read Glob Grep` only (no `Write`, `Edit` or `Bash`), `--permission-mode` **`default`** (so nothing outside those tools can run), and `--model` when a model is given. `buildReviewerPrompt({ change, task, specPaths, diff })` SHALL include the task id/title/body, every spec path, the diff, the instruction to judge only against the task and the spec scenarios, and the exact JSON answer format. The diff SHALL be at most 15,000 characters. When the task has `Files:` hints, only the per-file sections of the diff whose path overlaps a hinted path SHALL be included, and the other changed files SHALL be listed by name under "Also changed (not shown)". When the diff is cut, the prompt SHALL say "diff truncated" and tell the reviewer to `Read` the listed files it needs.

#### Scenario: Read-only reviewer
- **WHEN** reviewer args are built with model `haiku` and budget 1.5
- **THEN** the `--allowedTools` values are exactly `Read`, `Glob`, `Grep`, and the args contain **`--permission-mode default`,** `--model haiku` and `--max-budget-usd 1.5`

#### Scenario: Long diff truncated
- **WHEN** the prompt is built with a diff of 100,000 characters for a task without `Files:` hints
- **THEN** the prompt contains the first 15,000 characters of the diff and the text "diff truncated"

#### Scenario: Diff focused on the task's files
- **GIVEN** a diff touching `site/styles.css`, `site/index.html` and `docs/notes.md`, and a task with `Files: site/styles.css`
- **WHEN** the reviewer prompt is built
- **THEN** it contains the `site/styles.css` section, does not contain the other two sections' hunks, and lists `site/index.html` and `docs/notes.md` under "Also changed (not shown)"
