# isolation Specification

## Purpose
Running implement tasks on a review branch with one commit per passing task and automatic rollback of unsuccessful tasks, plus the in-place fallback.

_Introduced by change `add-review-and-undo` (archived 2026-12-02)._

## Requirements

### Requirement: Git wrapper
The system MUST run git only through `src/core/git.ts`, which SHALL call `git` with an argument array (never a shell string) and SHALL accept an injectable runner `(args, { cwd }) → Promise<{ exitCode, stdout, stderr }>`. When `git config user.email` is empty, commits SHALL add `-c user.name=Ralph GUI -c user.email=ralph-gui@localhost`.

#### Scenario: No shell
- **GIVEN** a spy runner
- **WHEN** `commitTask(cwd, "1.1", "Use \"quotes\" & $vars")` is called
- **THEN** the spy received an args array whose commit message element equals `ralph: 1.1 Use "quotes" & $vars` exactly

#### Scenario: Fallback identity
- **GIVEN** a temp repo with no `user.email` configured (isolated `HOME`/`GIT_CONFIG_GLOBAL`)
- **WHEN** a task is committed
- **THEN** the commit succeeds and its author email is `ralph-gui@localhost`

### Requirement: Branch isolation preconditions
When `isolation` is `"branch"` and the root is a git repository, starting an implement run MUST fail with a clear error (no files changed, no branch created) if: the working tree has changes outside `.ralph/` and outside the selected change's folder `openspec/changes/<change>/` (per `git status --porcelain`), HEAD is detached, or the repository has no commits. Uncommitted changes inside the selected change's folder (typically a fresh plan) SHALL be allowed and committed on the run branch as `ralph: plan <change>` before the first task; that commit is not a review task.

#### Scenario: Dirty tree refused
- **GIVEN** a temp git repo with an uncommitted change to `src/a.ts`
- **WHEN** an implement run is started
- **THEN** it fails with a message containing "commit or stash"
- **AND** `git branch --list "ralph/*"` is empty and `src/a.ts` is unchanged

#### Scenario: Fresh plan is allowed
- **GIVEN** a clean repo plus an uncommitted `openspec/changes/demo/` folder (the selected change)
- **WHEN** an implement run on `demo` starts
- **THEN** the preconditions pass and the run branch's first commit is `ralph: plan demo`, containing only files under `openspec/changes/demo/`

#### Scenario: Run logs don't count as dirty
- **GIVEN** a clean temp git repo whose only untracked files are under `.ralph/`
- **WHEN** an implement run is started
- **THEN** the preconditions pass

### Requirement: Run branch
In branch mode, a run started on a non-`ralph/` branch MUST create and check out `ralph/<sessionId>` from the current HEAD, recording the base branch name and base commit. A run started while a `ralph/` branch with a pending review session is checked out SHALL continue on that branch and session.

#### Scenario: Branch created
- **GIVEN** a clean repo on branch `main`
- **WHEN** an implement run starts
- **THEN** the current branch is `ralph/<sessionId>` and the session records `baseBranch: "main"`

#### Scenario: Continue a pending session
- **GIVEN** the repo is on `ralph/s1` with a pending session `s1`
- **WHEN** another implement run starts
- **THEN** no new branch is created and the session `s1` gains the new run's tasks

### Requirement: One commit per passing task
In branch mode, after a task passes its validators and is ticked, the runner MUST create exactly one commit containing all changes except `.ralph/`, with message `ralph: <id> <title>` and the trailers `Ralph-Session: <sessionId>` and `Ralph-Task: <id>`, using `--no-verify`. The commit hash SHALL be recorded in the review session and emitted in the `task_finished` event.

#### Scenario: Task commit
- **GIVEN** a fake Claude that edits `src/a.ts` and passing validators
- **WHEN** task 1.1 finishes
- **THEN** HEAD's message starts with `ralph: 1.1`, the commit touches `src/a.ts` and `tasks.md`, and no path under `.ralph/` is tracked

### Requirement: Rollback of unsuccessful tasks
In branch mode, when a task ends `failed`, `blocked` or `stopped`, the runner MUST run `git reset --hard <last task commit or base commit>` and `git clean -fd -e .ralph` before the next task or run end, so the working tree equals the last good commit. Ignored files SHALL NOT be removed.

#### Scenario: Blocked task leaves no trace
- **GIVEN** loop mode, `maxAttemptsPerTask` 1, a fake Claude that edits `src/a.ts` and creates `src/new.ts`, and a failing validator
- **WHEN** the run finishes `blocked`
- **THEN** `src/a.ts` matches the base commit, `src/new.ts` does not exist, and `git status --porcelain` (excluding `.ralph/`) is empty

#### Scenario: Ignored files survive
- **GIVEN** `.gitignore` lists `node_modules/` and `node_modules/x.js` exists
- **WHEN** a failed task is rolled back
- **THEN** `node_modules/x.js` still exists

### Requirement: No-isolation fallback
When `isolation` is `"none"`, or the root is not a git repository, runs MUST behave as in `build-ralph-gui` (edits in place, `checkpointCommits` honored), and the `run_started` event SHALL carry `isolation: "none"` and a `warning` explaining that changes cannot be undone.

#### Scenario: Not a git repo
- **GIVEN** a temp folder that is not a git repo
- **WHEN** an implement run starts with default config
- **THEN** it runs in place and `run_started.isolation` is `"none"` with a non-empty `warning`
