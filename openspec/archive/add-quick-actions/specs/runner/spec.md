# runner (delta for add-quick-actions)

## ADDED Requirements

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
