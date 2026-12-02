# Proposal: add-developer-hub

## Why
Ralph GUI covers the core loop (Plan → Implement → Review → Validate), but a developer still has to leave it constantly:
- to switch repos (restart the CLI with another path),
- to see where a project stands (`git status`, `git log`, which changes are half done),
- to answer "what did my runs cost, and what happened in yesterday's run?" (read `.ralph/runs/*.jsonl` by hand),
- to change settings (edit `.ralph/config.json` and hope the JSON and values are valid),
- to read the current specs (open `openspec/specs/` in an editor),
- to archive a finished change (run `/ralphy-archive` in a terminal; the spec merge was done by hand last time, and that manual merge even had a formatting bug).

The goal is that **the whole spec → code → review → ship loop lives in one app**. Ralph GUI deliberately does *not* become an editor or IDE; the user's editor is better at that.

## What
1. **Repo switcher.** Open any folder from the header, without restarting. A recent-repos list (last 10) is stored in `~/.ralph-gui/recent.json`. Switching is refused while a run is active.
2. **Overview screen** (the new default): current branch and upstream ahead/behind (no network), number of uncommitted files, last 5 commits, each open change with task progress (`done/total`), the pending review, and the last 5 runs.
3. **History screen:** every past run from `.ralph/runs/*.jsonl` with kind, mode, change, status, duration, cost and task counts; cost totals for today, the last 7 days and all time; click a run to replay its full log.
4. **Settings screen:** a form for `.ralph/config.json`: model, attempts, budget, isolation, checkpoint commits, allowed tools, and validators (or "use detected"). It's validated by the same rules as loading (so `bypassPermissions` stays impossible), warns about unrestricted shell access, and leaves the file unchanged on error.
5. **Specs screen:** read-only browser for `openspec/specs/`, listing each domain with its requirement and scenario counts and each requirement with its scenarios.
6. **Archive in the app:** an `archive` run that runs the validators and, if they pass, merges the change's spec deltas into `openspec/specs/` (ADDED / MODIFIED / REMOVED), then moves the change to `openspec/archive/<name>/`.
   - Open tasks block archiving unless the user explicitly allows exactly those task ids. Their status is then recorded in the archived `tasks.md`.
   - Any merge error (e.g. a MODIFIED requirement that doesn't exist) aborts before anything is written.
7. **Navigation:** a left sidebar with Overview, Plan, Implement, Review, Validate, History, Specs and Settings replaces the top tab row, which doesn't scale to 8 screens.

## Scope
- Core modules: `src/core/recent.ts`, `history.ts`, `overview.ts`, `spec-index.ts`, `archive.ts`; config writing in `config.ts`; new git read helpers in `git.ts`.
- Server: the workspace root becomes switchable (a mutable current root instead of the `const root` in `createApp`), plus the new endpoints.
- UI: sidebar, repo switcher, and the Overview, History, Settings and Specs screens, plus the Archive action.
- README and `openspec/project.md` updates.

## Non-goals
- A code editor, file tree, terminal or git GUI (staging, branching, push/pull/fetch). The app never touches the network.
- More than one active repo at a time, or running repos in parallel. The recent list is a quick switcher, not a multi-repo dashboard.
- Editing `openspec/specs/` from the UI. Specs change only through archived changes.
- Committing the archive result automatically. The user commits it like any other change.
- Notifications, scheduling or unattended queues (that's the future "overnight mode" change).
- A spec-scenario-to-test traceability report (the future "proof report" change).

## Risks
- **Switching repos mid-stream.** Mitigation: switching returns 409 while a run is active; past runs keep their own root, so their logs and SSE replays stay correct.
- **Opening arbitrary folders from the browser.** The server is already limited to 127.0.0.1 with Host and Origin checks. The open endpoint only accepts an existing directory and never lists the filesystem (no folder browser).
- **Archive corrupting specs.** Mitigation: the whole merge is computed in memory and checked first (every MODIFIED/REMOVED name must exist, no ADDED name may already exist). Files are written only if everything checks out, and the change folder is moved last. Scenario keyword bold (`**GIVEN**` etc.) is preserved; only other `**` highlighting inside MODIFIED blocks is removed.
- **Large histories.** Mitigation: summaries read each log once and are capped at the 200 newest runs; the full log is loaded only on demand.
- **Settings writing a bad config** that then blocks every run. Mitigation: values are validated with `mergeConfig` before writing, and unknown keys are rejected (typo protection).
