# runner (delta for token-quick-wins)

## MODIFIED Requirements

### Requirement: Single-pass mode
In `single` mode, for each selected open task in order, the runner MUST run Claude once, restore checkboxes, then run the validators once (**stopping at the first failing validator when `failFastValidators` is on**). If all **that ran** pass **and none was skipped**, it SHALL tick the task; otherwise it SHALL mark the task `failed` and continue to the next selected task. It SHALL NOT retry.

#### Scenario: One attempt only
- **GIVEN** a fake Claude and a validator that always fails
- **WHEN** a single-pass run on one task finishes
- **THEN** Claude was spawned exactly once, the task status is `failed`, and its checkbox is still open

#### Scenario: Pass ticks the box
- **GIVEN** validators that pass
- **WHEN** a single-pass run on task 1.2 finishes
- **THEN** task 1.2 is `done` and `tasks.md` shows `- [x] 1.2`

## ADDED Requirements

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
