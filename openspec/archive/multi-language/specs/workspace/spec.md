# workspace (delta for multi-language)

## MODIFIED Requirements

### Requirement: Validator detection
When `validators` is not configured, the system MUST detect validators for the effective language (the `language` override, else the detected one):
- **Node:** one validator per existing `package.json` script among `typecheck`, `test`, `lint`, `build`, in that order, run with the package manager taken from the lockfile (`pnpm run <name>`, `yarn <name>`, `bun run <name>`, else `npm run <name>`).
- **Python, Go, Rust, PHP, Java:** the validators listed in the `multi-language` proposal, only where the tool's config is present.

With no detected language, or nothing applicable, the list SHALL be empty. `detectValidators(root)` without a language argument SHALL keep returning the Node validators for a Node repo.

#### Scenario: Detect from scripts
- **GIVEN** `package.json` scripts `{ "build": "x", "test": "y" }`
- **WHEN** validators are detected
- **THEN** the result is `[{id:"test",command:"npm run test"},{id:"build",command:"npm run build"}]`

#### Scenario: No package.json
- **WHEN** validators are detected in a dir with no language marker
- **THEN** the result is `[]`

#### Scenario: Package manager from lockfile
- **GIVEN** `package.json` with script `test` and, in three repos, `pnpm-lock.yaml`, `yarn.lock` and `bun.lockb`
- **WHEN** validators are detected
- **THEN** the test commands are `pnpm run test`, `yarn test` and `bun run test`

#### Scenario: Python only what is configured
- **GIVEN** `pyproject.toml` mentioning `[tool.pytest.ini_options]` and `[tool.ruff]` but not mypy
- **WHEN** validators are detected
- **THEN** the result is `test: python -m pytest -q` and `lint: ruff check .`, with no typecheck

#### Scenario: Go and Rust
- **GIVEN** a repo with `go.mod`, and another with `Cargo.toml` not mentioning clippy
- **WHEN** validators are detected
- **THEN** Go gives `go test ./...`, `go vet ./...` and `go build ./...`; Rust gives `cargo test` and `cargo build`

### Requirement: Repo config with safe defaults
The system MUST load `<root>/.ralph/config.json` if present and merge it over defaults: `allowedTools` = **the default list for the effective language (Node:** `["Read","Edit","Write","Glob","Grep","Bash(npm run *)","Bash(npm test*)","Bash(npx vitest *)"]`**; other languages as listed in notes 7.4; never a bare `Bash` or `Bash(*)`)**, `model` = unset, `maxAttemptsPerTask` = 3, `runBudgetUsd` = 5, `checkpointCommits` = false, `isolation` = `"branch"`, `failFastValidators` = true, `validators` = auto-detected. A config whose `permissionMode` is `"bypassPermissions"` SHALL be rejected. An `isolation` value other than `"branch"` or `"none"` SHALL be rejected. A non-boolean `failFastValidators` SHALL be rejected.

#### Scenario: Defaults without config
- **GIVEN** no `.ralph/config.json` **in a Node repo**
- **WHEN** config is loaded
- **THEN** `maxAttemptsPerTask` is 3, `runBudgetUsd` is 5, `checkpointCommits` is false, `isolation` is `"branch"`, `failFastValidators` is true, and `allowedTools` contains "Edit" and "Bash(npm run *)"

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

#### Scenario: Go defaults
- **GIVEN** a repo with only `go.mod`
- **WHEN** config is loaded
- **THEN** `allowedTools` contains "Bash(go test *)", none of them is "Bash(npm run *)", and `configWarnings` is empty
