# api (delta for add-parallel-agents)

## ADDED Requirements

### Requirement: Agents on implement runs
`POST /api/runs` MUST accept an optional `agents` integer from 1 to 4. Other values SHALL return 400. With `agents > 1`, a workspace without branch isolation SHALL return 400 with a message mentioning "branch isolation" before any run starts.

#### Scenario: Invalid agents
- **WHEN** `POST /api/runs` is called with `agents: 5`, and then with `agents: 1.5`
- **THEN** both return 400

#### Scenario: Parallel needs git
- **GIVEN** a workspace that is not a git repo
- **WHEN** `POST /api/runs` is called with `agents: 2`
- **THEN** status is 400 and the error mentions "branch isolation"
