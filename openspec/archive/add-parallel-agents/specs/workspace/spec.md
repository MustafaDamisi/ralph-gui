# workspace (delta for add-parallel-agents)

## ADDED Requirements

### Requirement: Worktree setup setting
The config MUST accept an optional `worktreeSetup` string, default `"link"`, where `"link"` and `"none"` are special and any other non-empty string is a setup command. An empty or non-string value SHALL be rejected with an error mentioning `worktreeSetup`, and `writeConfig` SHALL accept the key.

#### Scenario: Default and command
- **GIVEN** no config, and separately `{"worktreeSetup": "npm ci"}`
- **WHEN** config is loaded
- **THEN** the first has `worktreeSetup: "link"` and the second `"npm ci"`
