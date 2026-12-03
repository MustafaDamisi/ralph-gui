# cli (delta for npm-publish)

## ADDED Requirements

### Requirement: Version flag
`--version` and `-v` MUST print only the package version and exit with code 0, without opening a workspace, checking Claude or starting a server, even when other arguments are present. The version SHALL be read from `package.json`, two levels up from the compiled `dist/src/cli.js` or one level up from `src/cli.ts`, and SHALL be "unknown" when neither can be read. USAGE SHALL show `[--version]`.

#### Scenario: Version wins
- **WHEN** the CLI parses `["/some/repo", "--version"]` and `["-v"]`
- **THEN** both return a version action with the `package.json` version, and no server is started

#### Scenario: Unknown flag still errors
- **WHEN** the CLI parses `["--nope"]`
- **THEN** it throws an error containing the USAGE text, which mentions `--version`

### Requirement: Port from environment
When `--port` is not given and `RALPH_GUI_PORT` is set to a valid port, the CLI MUST use it. An invalid `RALPH_GUI_PORT` SHALL produce the same error as an invalid `--port`, and `--port` SHALL win over the variable.

#### Scenario: Env fallback and precedence
- **GIVEN** `RALPH_GUI_PORT=5001`
- **WHEN** the CLI parses `[]`, then `["--port", "5002"]`
- **THEN** the ports are 5001, then 5002
