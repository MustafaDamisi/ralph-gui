# workspace (delta for token-quick-wins)

## MODIFIED Requirements

### Requirement: Repo config with safe defaults
The system MUST load `<root>/.ralph/config.json` if present and merge it over defaults: `allowedTools` = `["Read","Edit","Write","Glob","Grep","Bash(npm run *)","Bash(npm test*)","Bash(npx vitest *)"]`, `model` = unset, `maxAttemptsPerTask` = **3**, `runBudgetUsd` = 5, `checkpointCommits` = false, `isolation` = `"branch"`, **`failFastValidators` = true,** `validators` = auto-detected. A config whose `permissionMode` is `"bypassPermissions"` SHALL be rejected. An `isolation` value other than `"branch"` or `"none"` SHALL be rejected. **A non-boolean `failFastValidators` SHALL be rejected.**

#### Scenario: Defaults without config
- **GIVEN** no `.ralph/config.json`
- **WHEN** config is loaded
- **THEN** `maxAttemptsPerTask` is **3**, `runBudgetUsd` is 5, `checkpointCommits` is false, `isolation` is `"branch"`, **`failFastValidators` is true,** and `allowedTools` contains "Edit" and "Bash(npm run *)"

#### Scenario: Override
- **GIVEN** `.ralph/config.json` is `{"maxAttemptsPerTask": 2}`
- **WHEN** config is loaded
- **THEN** `maxAttemptsPerTask` is 2 and `runBudgetUsd` is still 5

#### Scenario: Bypass refused
- **GIVEN** `.ralph/config.json` is `{"permissionMode": "bypassPermissions"}`
- **WHEN** config is loaded
- **THEN** it throws an error mentioning "bypassPermissions"

#### Scenario: Bad isolation refused
- **GIVEN** `.ralph/config.json` is `{"isolation": "worktree"}`
- **WHEN** config is loaded
- **THEN** it throws an error mentioning "isolation"

#### Scenario: Bad fail-fast value refused
- **GIVEN** `.ralph/config.json` is `{"failFastValidators": "yes"}`
- **WHEN** config is loaded
- **THEN** it throws an error mentioning "failFastValidators"
