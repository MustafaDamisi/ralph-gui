# Proposal: workflow-ux

Source: `ralph-gui-improvement-notes.md` Section 3 (roadmap priority 6). See `openspec/roadmap.md`.

## Why
- The user has to leave the app to edit `tasks.md` by hand: Implement only selects and runs, and Plan offers raw text areas.
- They can't see what Claude is asked to do before paying for it.
- They get no signal when a long run finishes unless they're watching the tab.
- Dark mode follows the OS only, and there are no keyboard shortcuts. (All verified in the code.)

## What, in the notes' order (each part ships on its own)
- **A. Task management on Implement:** expand a task to edit its title and body (including `Files:`/`After:`), Add task (next id in the section), Delete (not for done tasks or tasks in a pending review; warns about dependents with a second confirmation), and Up/Down reorder (moves the whole block; warns when it contradicts `After:`).
  - The core helpers `updateTask`, `insertTask`, `deleteTask` and `moveTask` preserve every other byte of the file.
  - Task edits are refused while a run is active.
- **B. Prompt transparency:**
  - "View prompt" on Plan, Implement and Retry shows the exact prompt in a read-only modal with Copy, built by the same functions the runner uses (`POST /api/plan/preview`, `POST /api/runs/preview`).
  - A run-only "Extra instruction" (`extraInstructions` on `POST /api/runs`) is added to every attempt's prompt and never written to `tasks.md` unless the user clicks "Save to task".
- **C. Notifications:** a Settings toggle (off by default, stored per browser) that uses the browser Notification API when the tab is hidden; the document title shows running and finished states either way. **Sound is dropped in v1**, to keep the change small (the notes allow this).
- **D. Theme and shortcuts:** a Light/Dark/System toggle (`data-theme` on `<html>`, reusing the CSS variables) and shortcuts that are ignored while typing: Ctrl/Cmd+Enter runs (Implement) or plans (Plan), and Esc closes a dialog. **Number keys for tabs are skipped**: they would be easy to trigger by accident, and the sidebar is one click. A "Shortcuts" link lists them.
- **E. Previews:**
  - After a plan run: a summary (proposal first lines, task count, spec files) with "Open in editor" links.
  - In the Archive dialog: the dry-run spec merge (ADDED/MODIFIED/REMOVED per requirement) from `computeSpecMerge`, via `POST /api/changes/:name/archive/preview`.

## Decisions
- **The preview must match exactly:** a test asserts that the previewed prompt and the prompt the runner sends are byte-identical for one plan case and one implement case.
- **`PUT /api/changes/:name/files` (raw editing) stays unchanged;** task editing is additional.
- **New ids:** next id = last id in the section with its last number incremented (`2.3` → `2.4`); an empty section `N` gets `N.1`; no section gets `1.1`.

## Non-goals
No markdown editor or syntax highlighting, no drag-and-drop, no prompt templates, no email/Slack/webhooks, no sound.

## Risks
- **Byte-preservation bugs corrupting `tasks.md`.** Mitigation: helpers built on the existing offset-preserving split; CRLF round-trip tests; edits refused while a run is active.
- **Shortcuts firing while typing.** Mitigation: the handler ignores events whose target is an input, textarea, select or contenteditable.

## Implementation notes
- Task helpers work on byte ranges (a block is the task line plus its indented body), so CRLF files and every other byte survive. Moves swap neighbouring tasks within one section only.
- `insertTask` accepts the section as its heading text ("2. Build") or its leading number ("2"); the UI sends the heading text.
- Every task endpoint returns `{ tasks, warnings }` (plus `task` for edit/add), so the screen updates from the answer without reloading the change.
- One builder, `implementPromptFor` (runner.ts), makes the implement prompt for the runner and the preview; `planPromptFor` (runs.ts) does the same for plans. Tests compare the preview with what the fake Claude received, byte for byte.
- The retry preview sends `reviewerNote`; with a note, a done task can be previewed (a retry re-opens it).
- `extraInstructions` is saved in the run state, so a resumed run keeps it. "Save to task" appends it to the task body as a `**Note:**` line.
- `computeChangeMerge` (runs.ts) is shared by ArchiveRun and the archive preview.
- Signals live in `web/src/signals.ts` and are driven from `useRun`, so every kind of run updates the tab title. A paused run shows "⏸ Paused — Ralph GUI".
- Theme: `data-theme` on `<html>` (`light` / `dark`; System removes it); the OS dark rule now applies only when the theme isn't forced to light.
- Shortcuts: Ctrl/Cmd+Enter clicks the visible tab's `[data-shortcut="run"]` button; dialogs close themselves on Esc.
