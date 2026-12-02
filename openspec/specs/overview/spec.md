# overview Specification

## Purpose
A read-only snapshot of where the current repository and its OpenSpec changes stand.

_Introduced by change `add-developer-hub` (archived 2026-12-02)._

## Requirements

### Requirement: Project overview
The system MUST build an overview of the current workspace with:
- `git`: `null` when not a git repo, otherwise `{ branch, detached, upstream, ahead, behind, uncommitted, lastCommits }`:
  - `branch` is undefined when detached, and `detached` says whether HEAD is detached
  - `upstream`, `ahead` and `behind` are null when there is no upstream; they are computed from local refs only, never fetching
  - `uncommitted` counts changed or untracked paths excluding `.ralph/`
  - `lastCommits` holds up to 5 `{ hash, subject, author, date }`
- `changes`: one `{ name, done, total }` per open change.
- `pendingReview`: as in `GET /api/workspace`.
- `recentRuns`: the 5 newest run summaries.

It SHALL NOT modify the repository.

#### Scenario: Git repo overview
- **GIVEN** a temp repo on `main` with 6 commits, one modified file, one untracked file, a file under `.ralph/runs/`, and change `demo` with 1 of 3 tasks done
- **WHEN** the overview is built
- **THEN** `git.branch` is `main`, `git.uncommitted` is 2, `git.lastCommits` has 5 entries newest first, `git.upstream` is null, and `changes` equals `[{ name: "demo", done: 1, total: 3 }]`
- **AND** `git status --porcelain` output is the same before and after

#### Scenario: Ahead and behind from local refs
- **GIVEN** `main` tracks `origin/main` (a local ref created in the test), with 2 local commits not on `origin/main` and 1 commit on `origin/main` not on `main`
- **WHEN** the overview is built
- **THEN** `git.upstream` is `origin/main`, `ahead` is 2 and `behind` is 1

#### Scenario: Not a git repo
- **GIVEN** a temp folder that is not a git repo
- **WHEN** the overview is built
- **THEN** `git` is null and the other fields are still filled
