# workspace Specification

## Purpose
Opening a target repository, initializing OpenSpec in it, loading its `.ralph/config.json` with safe defaults, and detecting validators.

_Introduced by change `build-ralph-gui` (archived 2026-12-02)._ _Updated by `multi-language` (2026-12-03)._ _Updated by `ai-commit` (2026-12-03)._ _Updated by `token-quick-wins` (2026-12-03)._ _Updated by `add-parallel-agents` (2026-12-02)._ _Updated by `add-reviewer-agent` (2026-12-02)._ _Updated by `add-developer-hub` (2026-12-02)._ _Updated by `add-review-and-undo` (2026-12-02)._

## Requirements

### Requirement: Open a repository
The system MUST expose `openWorkspace(path)` returning `{ root, hasOpenSpec, changes, config }`, where `changes` lists the folder names under `openspec/changes/` that contain a `tasks.md`, sorted by name. It SHALL reject a path that does not exist or is not a directory.

#### Scenario: Existing OpenSpec repo
- **GIVEN** a temp dir with `openspec/changes/a-change/tasks.md` and `openspec/changes/b-change/tasks.md`
- **WHEN** `openWorkspace(dir)` is called
- **THEN** `hasOpenSpec` is `true` and `changes` equals `["a-change", "b-change"]`

#### Scenario: Plain repo
- **GIVEN** a temp dir with only `package.json`
- **WHEN** `openWorkspace(dir)` is called
- **THEN** `hasOpenSpec` is `false` and `changes` is `[]`

#### Scenario: Bad path
- **WHEN** `openWorkspace` is called with a path that does not exist
- **THEN** it rejects with an error whose message contains "not a directory"

### Requirement: Initialize OpenSpec
The system MUST expose `initOpenSpec(root)` that creates `openspec/specs/`, `openspec/changes/`, `openspec/archive/` and, only if missing, `openspec/project.md` with a stub template. It SHALL NOT modify or delete any existing file.

#### Scenario: Init on plain repo
- **GIVEN** a temp dir with `src/index.ts`
- **WHEN** `initOpenSpec(dir)` is called
- **THEN** the three folders and `openspec/project.md` exist
- **AND** `src/index.ts` is byte-identical to before

#### Scenario: Init keeps existing project.md
- **GIVEN** `openspec/project.md` contains "custom"
- **WHEN** `initOpenSpec(dir)` is called
- **THEN** `openspec/project.md` still contains exactly "custom"

### Requirement: Repo config with safe defaults
The system MUST load `<root>/.ralph/config.json` if present and merge it over defaults: `allowedTools` = the default list for the effective language (Node: `["Read","Edit","Write","Glob","Grep","Bash(npm run *)","Bash(npm test*)","Bash(npx vitest *)","Bash(node --test*)"]`; other languages as listed in notes 7.4; never a bare `Bash` or `Bash(*)`), `model` = unset, `maxAttemptsPerTask` = 3, `runBudgetUsd` = 5, `checkpointCommits` = false, `isolation` = `"branch"`, `failFastValidators` = true, `validators` = auto-detected. A config whose `permissionMode` is `"bypassPermissions"` SHALL be rejected. An `isolation` value other than `"branch"` or `"none"` SHALL be rejected. A non-boolean `failFastValidators` SHALL be rejected.

#### Scenario: Defaults without config
- **GIVEN** no `.ralph/config.json` in a Node repo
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

### Requirement: Validator detection
When `validators` is not configured, the system MUST detect validators for the effective language (the `language` override, else the detected one):
- Node: one validator per existing `package.json` script among `typecheck`, `test`, `lint`, `build`, in that order, run with the package manager taken from the lockfile (`pnpm run <name>`, `yarn <name>`, `bun run <name>`, else `npm run <name>`).
- Python, Go, Rust, PHP, Java: the validators listed in the `multi-language` proposal, only where the tool's config is present.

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

### Requirement: Reviewer settings
The config MUST accept `reviewer` (`"off"` | `"advisory"` | `"blocking"`, default `"off"`) and an optional `reviewerModel` (a model id as accepted for runs). Other values SHALL be rejected with an error naming the key. Both keys SHALL be accepted by `writeConfig`.

#### Scenario: Defaults and validation
- **GIVEN** no config, and separately `{"reviewer": "strict"}`
- **WHEN** config is loaded
- **THEN** the first has `reviewer: "off"`, and the second throws an error mentioning "reviewer"

### Requirement: Worktree setup setting
The config MUST accept an optional `worktreeSetup` string, default `"link"`, where `"link"` and `"none"` are special and any other non-empty string is a setup command. An empty or non-string value SHALL be rejected with an error mentioning `worktreeSetup`, and `writeConfig` SHALL accept the key.

#### Scenario: Default and command
- **GIVEN** no config, and separately `{"worktreeSetup": "npm ci"}`
- **WHEN** config is loaded
- **THEN** the first has `worktreeSetup: "link"` and the second `"npm ci"`

### Requirement: Commit model setting
The config MUST accept an optional `commitModel` (a model id as accepted for runs, no default). It SHALL be rejected with an error naming the key when invalid, and accepted by `writeConfig`.

#### Scenario: Optional, validated
- **GIVEN** no config, then `{"commitModel": "haiku"}`, then `{"commitModel": "a b"}`
- **WHEN** config is loaded
- **THEN** the first has no `commitModel`, the second has `haiku`, and the third throws mentioning "commitModel"
