# parallel (delta for multi-language)

## MODIFIED Requirements

### Requirement: Worktree per task
With `agents > 1`, each task MUST run in its own git worktree at `<ralphHome>/worktrees/<repoKey>/<runId>-<taskId>` (repoKey = the root folder's sanitized name plus the first 8 hex characters of the SHA-256 of the resolved root), detached at the run branch's HEAD when the task starts. Retries after failing validators SHALL reuse the same worktree, so Claude can fix its own previous attempt as in sequential runs; only a landing conflict SHALL replace it with a fresh worktree at the newer HEAD. Claude and the validators SHALL use the worktree as `cwd`. Then `worktreeSetup` applies:
- `"link"` (default): **for Node repos,** link `<root>/node_modules` into the worktree, with a `junction` on win32, when it exists. **For other languages, nothing is linked and one log line explains why (Python's `.venv` holds absolute paths; Go, Rust, PHP and Java caches are global).**
- `"none"`: nothing.
- Any other string: run it as a command in the worktree through the injected exec; a failing setup fails the attempt with its output.

A linked `node_modules` SHALL never be staged, committed or shown in a diff, and removing a worktree SHALL remove only the link, never the repo's own `node_modules`. Worktrees SHALL be removed when their task ends, and the run's worktree folder SHALL be removed and `git worktree prune` run at run end and at the start of every parallel run.

#### Scenario: Isolated edits
- **GIVEN** `agents: 2`, tasks 1.1 and 1.2, and a fake Claude that writes `out-<taskId>.txt` in its `cwd`
- **WHEN** both run
- **THEN** each `cwd` was a different folder outside the repo, neither file appeared in the main working tree before landing, and no worktree folders remain after the run

#### Scenario: Linked node_modules
- **GIVEN** `<root>/node_modules/pkg/index.js` exists and `worktreeSetup` is the default
- **WHEN** a parallel task runs and lands
- **THEN** inside its worktree `node_modules/pkg/index.js` is readable while the task runs, the landed commit contains no `node_modules` path, and after the run `<root>/node_modules/pkg/index.js` still exists

#### Scenario: Nothing linked for Python
- **GIVEN** a Python repo with a `.venv/` folder and the default `worktreeSetup`
- **WHEN** a parallel task's worktree is set up
- **THEN** no `.venv` or `node_modules` link exists in the worktree and a log line mentions ".venv"
