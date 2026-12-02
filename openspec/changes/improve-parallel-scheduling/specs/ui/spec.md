# ui (delta for improve-parallel-scheduling)

## ADDED Requirements

### Requirement: Parallel progress display
During an implement run with more than one agent, the Implement screen MUST show:
- "Running: n of N agents" (n = tasks currently `running`, N = the run's `agents` from `run_started`).
- A `waiting` pill with the reason as its tooltip for tasks that got `task_waiting` and have not started.
- Pills for `skipped` and `conflict`.

The output panel SHALL render `conflict_retry` as `Resolving conflict for <id> (retry r of m): <files>`, not as a new agent. `task_finished.conflicts`, when above 0, SHALL be shown next to the task's status.

#### Scenario: Counter and waiting
- **GIVEN** a run started with `agents: 2`, `task_started` for 1.1 and 1.3, and `task_waiting` for 1.2 with reason "files: site/styles.css"
- **WHEN** the events arrive
- **THEN** the screen shows "Running: 2 of 2 agents", and 1.2 shows "waiting" with title "files: site/styles.css"

#### Scenario: Conflict retry line
- **WHEN** `conflict_retry` arrives for 1.2 with retry 1, max 3 and files `["a.txt"]`
- **THEN** the output contains "Resolving conflict for 1.2 (retry 1 of 3): a.txt"
