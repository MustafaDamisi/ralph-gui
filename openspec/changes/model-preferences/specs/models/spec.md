# models (delta for model-preferences)

## ADDED Requirements

### Requirement: Model resolution
`resolveModel(role, { config, runOverride?, task? })` in `src/core/models.ts` MUST return `{ model, source }` using:
- **plan:** `runOverride` → `planModel` → undefined;
- **implement:** `runOverride` → `implementModel` → `model` → undefined;
- **reviewer:** `reviewerModel` → the resolved implement model for the same task (source "same as implement") → undefined;
- **commit:** `runOverride` → `commitModel` → undefined.

`undefined` means Claude Code's default (no `--model` flag). The runner, plan run, reviewer and commit-message run SHALL all use this function, and no code path SHALL substitute a model the user did not choose.

#### Scenario: Order per role
- **GIVEN** config `{ model: "m0", implementModel: "m1", planModel: "p1" }`
- **WHEN** implement is resolved with and without the override "o1", plan without an override, and commit without anything
- **THEN** implement gives "o1", then "m1"; plan gives "p1"; commit gives undefined with source "default"

#### Scenario: Reviewer same as implement
- **GIVEN** no `reviewerModel` and `implementModel: "sonnet"`
- **WHEN** the reviewer model is resolved
- **THEN** it is "sonnet" with source "same as implement"

### Requirement: Auto routing tiers
When the implement model resolves to `"auto"`, the runner MUST pick per task: the cheap tier when `task.files` has at most 2 entries and the title and body contain none of the keywords refactor, migration, architecture, auth, payment (case-insensitive); otherwise the balanced tier; the strong tier only for a retry with `useStrongModel`. An unset tier SHALL fall back cheap → balanced → undefined and strong → balanced → undefined. The chosen model SHALL be recorded in each `attempt_finished` as `model`.

#### Scenario: Only cheap and balanced set
- **GIVEN** `cheapModel: "haiku"`, `balancedModel: "sonnet"`, no `strongModel`, and Auto on
- **WHEN** a 1-file task runs, a task with "refactor" in its title runs, and a retry with `useStrongModel` runs
- **THEN** the models are haiku, sonnet and sonnet, and each `attempt_finished` carries that model

#### Scenario: No tiers set
- **GIVEN** Auto on and no tier models
- **WHEN** any task runs
- **THEN** no `--model` flag is passed

### Requirement: No hardcoded defaults
`DEFAULT_CONFIG` MUST leave `model`, `planModel`, `implementModel`, `reviewerModel`, `commitModel`, `cheapModel`, `balancedModel` and `strongModel` undefined. All of these keys SHALL be accepted by `writeConfig`, validated with `isValidModelId` (`implementModel` also accepts `"auto"`), and rejected with an error naming the key when invalid.

#### Scenario: Defaults stay unset
- **WHEN** `DEFAULT_CONFIG` is inspected and an empty config is loaded
- **THEN** every listed model key is undefined

#### Scenario: Invalid tier rejected
- **GIVEN** `{"cheapModel": "a b"}`
- **WHEN** config is loaded
- **THEN** it throws an error mentioning "cheapModel"

### Requirement: Rejected model is reported, never replaced
When the first Claude call of a run fails and its error text mentions the model id or "model", the run MUST end `error` with a message naming the model and its source (for example "Implement model from Settings") and suggesting checking Settings. No other model SHALL be tried.

#### Scenario: Typo in Settings
- **GIVEN** `implementModel: "sonet"` and a fake Claude that exits with an error result "model sonet not found"
- **WHEN** an implement run starts
- **THEN** the run ends `error`, the error names "sonet" and "Implement model from Settings", and Claude was spawned exactly once
