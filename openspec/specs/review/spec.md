# review Specification

## Purpose
Reviewing a run branch task by task (diff, accept, reject, retry with note) and finishing it by merging or discarding.

_Introduced by change `add-review-and-undo` (archived 2026-12-02)._

## Requirements

### Requirement: Review session store
Each run branch MUST have one review session persisted at `<root>/.ralph/reviews/<sessionId>.json` with `{ id, branch, baseBranch, baseCommit, status: "pending" | "merged" | "discarded", tasks: [{ taskId, title, commit, decision: "pending" | "accepted" | "rejected", revertCommit? }] }`. The store SHALL survive a server restart, and `GET`-style reads SHALL NOT modify git state.

#### Scenario: Persisted across restart
- **GIVEN** a finished branch-mode run that committed tasks 1.1 and 1.2
- **WHEN** a new app instance is created for the same root
- **THEN** the pending session lists tasks 1.1 and 1.2 with their commit hashes and `decision: "pending"`

### Requirement: Task diff
The system MUST return, for a task in a session, the list of changed files with added/removed line counts (`git diff --numstat <commit>^ <commit>`) and the unified diff text (`git diff <commit>^ <commit>`), excluding `.ralph/`.

#### Scenario: Diff of one task
- **GIVEN** task 1.1's commit changed `src/a.ts` from `a` to `b`
- **WHEN** the diff for 1.1 is requested
- **THEN** files equal `[{ path: "src/a.ts", additions: 1, deletions: 1 }, …tasks.md]` and the text contains `-a` and `+b`

### Requirement: Accept and reject
Accepting a task MUST only record `decision: "accepted"`. Rejecting a task MUST `git revert --no-edit <commit>` on the run branch (the repo must be on that branch with a clean tree) and record `decision: "rejected"` with the revert commit. Because neighbouring tasks tick adjacent lines of `tasks.md`, a conflict in the change's `tasks.md` alone SHALL be resolved automatically by keeping the current file with the rejected task un-ticked. Any other conflict SHALL run `git revert --abort`, leave the branch and session unchanged, and report a conflict naming the task.

#### Scenario: Reject reverts
- **GIVEN** a session with committed tasks 1.1 and 1.2 that touch different files
- **WHEN** task 1.1 is rejected
- **THEN** 1.1's file changes are gone from the working tree, 1.2's remain, `tasks.md` shows `- [ ] 1.1` and `- [x] 1.2`, and the decision is `rejected`

#### Scenario: Reject conflict
- **GIVEN** task 1.2 edited the same lines as task 1.1
- **WHEN** task 1.1 is rejected
- **THEN** a conflict error mentioning "1.1" is returned, HEAD is unchanged and `git status --porcelain` is empty

### Requirement: Retry with note
Retrying a task MUST reject it as above (if not already rejected) and then start an implement run for that task on the same branch and session, with the given mode, whose prompt contains a `## Reviewer note` section with the user's note. The retried task's new commit SHALL replace the old entry's `commit` and reset its decision to `pending`.

#### Scenario: Note reaches Claude
- **GIVEN** a pending session with task 1.1
- **WHEN** 1.1 is retried with note "use a Map instead of an object"
- **THEN** the fake Claude's prompt contains "## Reviewer note" and "use a Map instead of an object"

### Requirement: Finish the session
Merging MUST be refused unless every task decision is `accepted` or `rejected`. Merge SHALL check out the base branch and run `git merge --no-ff -m "ralph: merge <sessionId> (<change list>)" <branch>`. On conflict it SHALL run `git merge --abort`, check the run branch out again, and report the conflict. On success it SHALL delete the run branch and mark the session `merged`. Discard MUST check out the base branch, delete the run branch with `git branch -D`, and mark the session `discarded`.

#### Scenario: Merge blocked by pending tasks
- **GIVEN** a session where task 1.2 is still `pending`
- **WHEN** merge is requested
- **THEN** it is refused with a message naming 1.2 and git state is unchanged

#### Scenario: Merge
- **GIVEN** a session where 1.1 is accepted and 1.2 is rejected
- **WHEN** merge is requested
- **THEN** the current branch is the base branch, it contains 1.1's change and not 1.2's, `ralph/<sessionId>` no longer exists, and the session is `merged`

#### Scenario: Discard
- **WHEN** a pending session is discarded
- **THEN** the current branch is the base branch, its HEAD equals `baseCommit`, and the run branch is deleted
