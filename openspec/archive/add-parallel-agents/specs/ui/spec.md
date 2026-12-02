# ui (delta for add-parallel-agents)

## ADDED Requirements

### Requirement: Parallel agents on Implement
The Implement screen MUST show an "Agents" control with the values 1–4 (default 1), disabled with an explanation when the workspace isolation is not `"branch"`. Values above 1 SHALL add `agents` to the run request. During a run, every running task SHALL show "running", the output panel SHALL prefix lines with `[<task id>]` when more than one task has run, and a "Show" filter (All, or one task) SHALL limit the panel to that task's lines. The `conflict` status SHALL have its own pill.

#### Scenario: Two agents requested
- **GIVEN** isolation `"branch"` and open tasks 1.1 and 1.2
- **WHEN** the user sets Agents to 2 and clicks "Run"
- **THEN** the request body is `{"change":"demo","taskIds":["1.1","1.2"],"mode":"single","agents":2}`

#### Scenario: Filtered output
- **GIVEN** a run emitting `log` "from one" for 1.1 and "from two" for 1.2, with both tasks started
- **WHEN** the user picks "1.2" in "Show"
- **THEN** the output panel contains "[1.2] from two" and not "from one"

#### Scenario: Disabled without branch isolation
- **GIVEN** a workspace with isolation `"none"`
- **WHEN** the Implement screen renders
- **THEN** the Agents control is disabled and explains that parallel agents need git
