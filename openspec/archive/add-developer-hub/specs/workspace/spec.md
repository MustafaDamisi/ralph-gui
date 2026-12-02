# workspace (delta for add-developer-hub)

## ADDED Requirements

### Requirement: Recent repositories
The system MUST keep a list of recently opened workspace roots in `<home>/recent.json`, where `<home>` is `$RALPH_GUI_HOME` if set, otherwise `~/.ralph-gui`. Each entry SHALL be `{ path, openedAt }`. Opening a root SHALL move it to the front (no duplicates, compared by resolved path, case-insensitively on win32), and the list SHALL keep at most 10 entries. Entries whose folder no longer exists SHALL be omitted when the list is read. A missing or corrupt file SHALL be treated as an empty list.

#### Scenario: Most recent first, no duplicates
- **GIVEN** roots A, B, then A again are recorded
- **WHEN** the list is read
- **THEN** it is `[A, B]`

#### Scenario: Capped at 10
- **GIVEN** 12 different existing roots are recorded
- **WHEN** the list is read
- **THEN** it has 10 entries, starting with the last one recorded

#### Scenario: Missing folders and corrupt file
- **GIVEN** a recorded root that has since been deleted, and separately a `recent.json` containing `{oops`
- **WHEN** the list is read
- **THEN** the deleted root is not listed, and the corrupt file yields `[]` without throwing

### Requirement: Config editing
The system MUST provide `writeConfig(root, values)`. It SHALL accept only the keys `allowedTools`, `model`, `maxAttemptsPerTask`, `runBudgetUsd`, `checkpointCommits`, `isolation` and `validators` (any other key → error naming it), validate the values with the same rules as loading (`mergeConfig`), and only then write `values` (not the merged defaults) as pretty-printed JSON to `<root>/.ralph/config.json`. On any error the existing file SHALL be unchanged. `configWarnings(config)` SHALL return a warning for each allowed tool that grants unrestricted shell access (`Bash`, `Bash(*)` or `Bash(* *)`).

#### Scenario: Valid values written
- **WHEN** `writeConfig(root, { maxAttemptsPerTask: 3, isolation: "none" })` is called
- **THEN** `.ralph/config.json` parses to exactly `{ "maxAttemptsPerTask": 3, "isolation": "none" }` and `loadConfig(root).runBudgetUsd` is still 5

#### Scenario: Invalid values rejected, file unchanged
- **GIVEN** `.ralph/config.json` contains `{"runBudgetUsd": 2}`
- **WHEN** `writeConfig` is called with `{ "permissionMode": "bypassPermissions" }`, then with `{ "runBudgetUsd": -1 }`, then with `{ "maxAttempts": 3 }`
- **THEN** each call throws (mentioning `permissionMode`, `runBudgetUsd` and `maxAttempts` respectively) and the file still contains `{"runBudgetUsd": 2}`

#### Scenario: Unrestricted shell warning
- **WHEN** `configWarnings` is given `allowedTools: ["Read", "Bash"]`
- **THEN** it returns one warning that mentions "Bash" and "unrestricted"
