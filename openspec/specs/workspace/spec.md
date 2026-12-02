# workspace Specification

## Purpose
Opening a target repository, initializing OpenSpec in it, loading its `.ralph/config.json` with safe defaults, and detecting validators.

_Introduced by change `build-ralph-gui` (archived 2026-12-02)._ _Updated by `add-review-and-undo` (2026-12-02)._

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
The system MUST load `<root>/.ralph/config.json` if present and merge it over defaults: `allowedTools` = `["Read","Edit","Write","Glob","Grep","Bash(npm run *)","Bash(npm test*)","Bash(npx vitest *)"]`, `model` = unset, `maxAttemptsPerTask` = 5, `runBudgetUsd` = 5, `checkpointCommits` = false, `isolation` = `"branch"`, `validators` = auto-detected. A config whose `permissionMode` is `"bypassPermissions"` SHALL be rejected. An `isolation` value other than `"branch"` or `"none"` SHALL be rejected.

#### Scenario: Defaults without config
- **GIVEN** no `.ralph/config.json`
- **WHEN** config is loaded
- **THEN** `maxAttemptsPerTask` is 5, `runBudgetUsd` is 5, `checkpointCommits` is false, `isolation` is `"branch"`, and `allowedTools` contains "Edit" and "Bash(npm run *)"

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

### Requirement: Validator detection
When `validators` is not configured, the system MUST create one validator for each of the `package.json` scripts `typecheck`, `test`, `lint`, `build` that exists, in that order, each running `npm run <name>`. With no `package.json`, the list SHALL be empty.

#### Scenario: Detect from scripts
- **GIVEN** `package.json` scripts `{ "build": "x", "test": "y" }`
- **WHEN** validators are detected
- **THEN** the result is `[{id:"test",command:"npm run test"},{id:"build",command:"npm run build"}]`

#### Scenario: No package.json
- **WHEN** validators are detected in a dir with no `package.json`
- **THEN** the result is `[]`
