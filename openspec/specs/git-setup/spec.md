# git-setup Specification

## Purpose
Turning a plain folder into a git repository with a reviewed, secret-aware first commit.

_Introduced by change `add-quick-actions` (archived 2026-12-02)._

## Requirements

### Requirement: Initialize a repository
`initRepository(root)` MUST, when `root` is not inside a git work tree, run `git init -b main` (falling back to `git init` plus `git symbolic-ref HEAD refs/heads/main` if `-b` is unsupported). In all cases it SHALL ensure `<root>/.gitignore` contains the lines `node_modules/`, `.ralph/runs/`, `.ralph/reviews/` and `.env*`, appending only missing lines (keeping the file's existing content and line endings) or creating the file. It SHALL NOT commit anything, and it SHALL fail with a clear error when `root` is already inside a repository that has commits.

#### Scenario: Plain folder
- **GIVEN** a temp folder with `src/a.ts` and no git
- **WHEN** `initRepository` runs
- **THEN** it is a git repo on branch `main` with no commits, and `.gitignore` contains the four lines

#### Scenario: Existing .gitignore kept
- **GIVEN** a `.gitignore` containing `dist\r\nnode_modules/\r\n`
- **WHEN** `initRepository` runs
- **THEN** the file starts with `dist\r\nnode_modules/\r\n`, uses `\r\n`, and gains only `.ralph/runs/`, `.ralph/reviews/` and `.env*`

#### Scenario: Already set up
- **GIVEN** a repo with commits
- **WHEN** `initRepository` runs
- **THEN** it throws an error mentioning "already" and nothing changes

### Requirement: First commit preview
`previewInitialCommit(root)` MUST return `{ files, suspicious, identity }` for a repo without commits:
- `files`: every path `git add -A` would stage, respecting `.gitignore`, with `.ralph/` excluded.
- `suspicious`: the paths whose file name matches `.env*`, `*.pem`, `*.key`, `id_rsa*` or `*credentials*.json`.
- `identity`: `{ name, email }` from git config, or null when either is missing.

It SHALL NOT change the index or the working tree.

#### Scenario: Preview flags secrets
- **GIVEN** a fresh repo (after `initRepository`) with `src/a.ts`, `config/prod.key`, `node_modules/x.js` and `.env.local`
- **WHEN** the preview is built
- **THEN** `files` contains `src/a.ts`, `config/prod.key` and `.gitignore` but not `node_modules/x.js` or `.env.local` (ignored), and `suspicious` is `["config/prod.key"]`
- **AND** `git status --porcelain` is the same before and after

### Requirement: First commit
`makeInitialCommit(root, { name?, email?, confirmSuspicious })` MUST refuse when the repo already has commits, when the preview has suspicious files and `confirmSuspicious` is not true, or when there is no git identity and no `name`/`email` is given. Given `name` and `email`, it SHALL save them with `git config --local`. It SHALL then commit all files from the preview with the message `Initial commit` (hooks are not skipped) and return the commit hash.

#### Scenario: Commit with a new identity
- **GIVEN** a fresh repo with `src/a.ts` and no git identity
- **WHEN** `makeInitialCommit` is called with `name: "Dev"`, `email: "dev@example.com"`
- **THEN** HEAD's message is `Initial commit`, its author is `Dev <dev@example.com>`, and `git config --local user.email` is `dev@example.com`

#### Scenario: Suspicious files need confirmation
- **GIVEN** the preview flags `config/prod.key`
- **WHEN** `makeInitialCommit` is called without `confirmSuspicious`
- **THEN** it throws an error naming `config/prod.key` and the repo still has no commits

#### Scenario: Missing identity refused
- **GIVEN** no git identity and no name/email given
- **WHEN** `makeInitialCommit` is called
- **THEN** it throws an error mentioning "name and email"
