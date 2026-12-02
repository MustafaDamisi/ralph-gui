# workspace (delta for improve-parallel-scheduling)

## ADDED Requirements

### Requirement: Conflict retry setting
The config MUST accept `maxConflictRetries`, an integer from 0 to 10, default 3. Other values SHALL be rejected with an error naming the key, and `writeConfig` SHALL accept the key.

#### Scenario: Default and bounds
- **GIVEN** no config, then `{"maxConflictRetries": 0}`, then `{"maxConflictRetries": 11}`
- **WHEN** config is loaded
- **THEN** the values are 3, then 0, and the last throws an error mentioning "maxConflictRetries"
