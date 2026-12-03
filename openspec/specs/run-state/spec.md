# run-state Specification

## Purpose
Requirements introduced by change `pause-resume`.

_Introduced by change `pause-resume` (archived 2026-12-03)._

## Requirements

### Requirement: Run state file
Implement runs MUST keep `<root>/.ralph/runs/<runId>.state.json` with the fields listed in the proposal, written atomically (temp file + rename) on `run_started`, every `attempt_finished`, every `task_finished`, and on pause, stop and finish (status `running`, `paused` or `finished`). It SHALL NOT contain prompts or Claude output. Failure output is limited to the last 4,000 characters per validator. `readRunState(root, id)` SHALL return the parsed state, throw a not-found error for an unknown id or an id that is not a plain file name, and throw a "corrupt state" error (not crash) for invalid JSON or missing required fields.

#### Scenario: Round trip
- **GIVEN** a loop run on tasks 1.1 and 1.2 where 1.1 passes and 1.2 fails once
- **WHEN** the state file is read after `task_finished` for 1.1 and `attempt_finished` for 1.2
- **THEN** it has `taskStatus["1.1"] = "done"`, `attempts["1.2"] = 1`, a `totalCostUsd` equal to the sum of the attempt costs, and `lastGoodCommit` equal to the run branch HEAD

#### Scenario: Corrupt state rejected
- **GIVEN** a state file containing `{oops`
- **WHEN** it is read
- **THEN** a "corrupt state" error is thrown, and the server stays up

### Requirement: Crash detection
On server start, every state file with `status: "running"` MUST be rewritten to `status: "interrupted"`, and a `run_interrupted` event (with reason "server stopped while the run was active") SHALL be appended to that run's log. State files with `paused` SHALL be left unchanged. No run SHALL be started or resumed automatically.

#### Scenario: Running becomes interrupted
- **GIVEN** a state file with `status: "running"` and another with `status: "paused"`
- **WHEN** a new app instance is created for that root
- **THEN** the first is `interrupted`, its log ends with `run_interrupted`, the second is still `paused`, and no Claude process was spawned
