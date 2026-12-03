# git-commit Specification

## Purpose
Requirements introduced by change `ai-commit`.

_Introduced by change `ai-commit` (archived 2026-12-03)._

## Requirements

### Requirement: Uncommitted files
`git.dirtyFiles()` MUST return `{ path, status }` for every changed or untracked path outside `.ralph/`, where `status` is `M`, `A`, `D`, `R` or `??` from `git status --porcelain -z`. `dirtyPaths()` SHALL keep its current behavior.

#### Scenario: Statuses parsed
- **GIVEN** a repo with a modified `a.txt`, a deleted `b.txt`, a new untracked `c.txt`, a staged new `d.txt` and `.ralph/runs/x.jsonl`
- **WHEN** `dirtyFiles()` is called
- **THEN** it returns `a.txt` M, `b.txt` D, `c.txt` ??, `d.txt` A, and nothing under `.ralph/`

### Requirement: Commit prompt diff
`buildCommitDiff(root, files)` MUST produce at most 8,000 characters: the `git diff HEAD --stat` lines for the files, then their diff, then "new file" sections for untracked text files. Lockfiles and binary files SHALL appear only in the stat. Files matching the secret patterns from `git-setup.ts` SHALL never appear in any part of it and SHALL be returned separately as `excluded`. The text SHALL end with "…(truncated)" when cut.

#### Scenario: Secrets and lockfiles stay out
- **GIVEN** dirty `src/a.ts`, `.env.local` (tracked), `package-lock.json` and a new untracked `src/b.ts`
- **WHEN** the diff is built for all of them
- **THEN** it contains `src/a.ts`'s hunk and `src/b.ts`'s content, lists `package-lock.json` only in the stat, never mentions `.env.local`, and `excluded` is `[".env.local"]`

#### Scenario: Truncated
- **WHEN** the diff for a 50,000-character change is built
- **THEN** it is at most 8,000 characters and ends with "…(truncated)"

### Requirement: Commit message run
A `CommitMessageRun` (`kind: "commit-message"`) MUST make exactly one Claude call with no allowed tools, `--permission-mode default`, no built-in tools loaded (`--tools ""`), no MCP servers (`--strict-mcp-config`), its own short `--system-prompt` instead of Claude Code's, `--max-budget-usd 0.50`, and the model resolved as picker → `config.commitModel` → Claude Code default. The prompt comes from `buildCommitMessagePrompt(diff)`: Conventional Commits, subject at most 72 characters, types `feat|fix|docs|style|refactor|test|chore` only, 2–6 bullet lines, no mention of AI/Claude/Ralph GUI, and "reply with ONLY the commit message". The run SHALL return the message text (trimmed, with surrounding code fences removed) and its cost, and SHALL emit `run_started`/`run_finished` like other runs. An empty diff SHALL be rejected before any Claude call. When the CLI ends with an error after Claude already wrote the message (for example the budget ran out), the run SHALL still return that message and log why; when no message was written, the error SHALL name the cause (the budget used up, with the cost).

#### Scenario: One cheap call, no tools
- **WHEN** a commit message run is built for a small diff with no model set
- **THEN** its args contain `--permission-mode default` and `--max-budget-usd 0.5`, and contain neither `--allowedTools` nor `--model`; the prompt contains the diff, "72" and "Conventional Commits"

#### Scenario: Fences stripped
- **GIVEN** a fake Claude answering "```\nfeat(ui): add x\n\n- one\n```"
- **WHEN** the run finishes
- **THEN** the message is "feat(ui): add x\n\n- one"

### Requirement: Commit selected files
`git.commitSelected(message, files)` MUST run `git add -- <files>` and then `git commit` with the message split into a subject `-m` and a body `-m`, **without** `--no-verify`, using the fallback identity only when git has none. It SHALL return the new hash. If a hook fails, it SHALL throw `GitError` with the hook output and leave nothing committed. Only the given files SHALL be in the commit.

#### Scenario: Only selected files, hooks run
- **GIVEN** dirty `a.txt` and `b.txt` and a spy git runner
- **WHEN** `commitSelected("fix: a\n\n- one", ["a.txt"])` runs
- **THEN** the commit contains only `a.txt`, `b.txt` stays dirty, and no git call contained `--no-verify`

#### Scenario: Hook failure
- **GIVEN** a `pre-commit` hook that prints "lint failed" and exits 1
- **WHEN** `commitSelected` runs
- **THEN** it throws an error containing "lint failed" and HEAD is unchanged
