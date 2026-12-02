# runner (delta for add-review-and-undo)

## MODIFIED Requirements

### Requirement: Optional checkpoint commits
When `checkpointCommits` is true, **isolation is `"none"`,** and the workspace is a git repo, the runner MUST run `git add -A` and `git commit -m "ralph: <task id> <title>"` after ticking a task. When false, it SHALL NOT run any git command **in `"none"` mode. In branch mode, `checkpointCommits` is ignored, because every passing task is always committed to the run branch (see isolation: One commit per passing task).**

#### Scenario: Off by default
- **GIVEN** default config **with `isolation: "none"`** and an injected command runner spy
- **WHEN** a task passes
- **THEN** the spy received no command starting with `git`

#### Scenario: Ignored in branch mode
- **GIVEN** branch mode and `checkpointCommits: false`
- **WHEN** a task passes
- **THEN** the run branch still gains exactly one commit for that task

### Requirement: Prompt contents
The implement prompt MUST include: the change name, the task id/title/body, the paths of the change's `proposal.md` and spec deltas, the instruction "Do NOT edit checkboxes in tasks.md", and the list of validator commands. On a retry, it SHALL also include the failing validators' names and the last 4000 characters of their output. **When the run was started from a review retry, it SHALL include a `## Reviewer note` section with the note verbatim, on every attempt.**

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
