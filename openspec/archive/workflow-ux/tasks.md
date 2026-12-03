# Tasks: workflow-ux

Do these in order (A → E). Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Tests never spawn the real `claude` and never use the network.

## A. Task management
- [x] 1.1 Core task-editing helpers
  - **Implementation:** `updateTask`, `insertTask`, `deleteTask` and `moveTask` in `tasks-file.ts`, built on `splitLines` offsets (a block is the task line plus the following lines indented deeper than it, the same rule as `parseTasks`).
  - **Files:** src/core/tasks-file.ts, tests/core/tasks-file.test.ts
  - **Test plan:** *Edit keeps everything else*, *Insert gets the next id*, and *Move and delete*, plus an unknown id and an empty title.
- [x] 1.2 Task endpoints
  - **Implementation:** the four endpoints, with the busy check, review-session protection (`loadSessions`) and the warnings (reusing `dependencyProblems`/`overlaps` style messages).
  - **Files:** src/server/app.ts, tests/server/tasks-api.test.ts
  - **After:** 1.1
  - **Test plan:** `tests/server/tasks-api.test.ts`: *Edit refused while running*, *Delete warns about dependents*, and the 400/404 cases.
- [x] 1.3 Implement screen editing UI
  - **Implementation:** expandable rows, edit form, Add task, Up/Down, Delete with confirmations; api methods `updateTask`, `addTask`, `deleteTask` and `moveTask`.
  - **Files:** web/src/screens/ImplementScreen.tsx, web/src/api.ts, web/src/styles.css, tests/ui/implement.test.tsx
  - **After:** 1.2
  - **Test plan:** *Edit and save* and *Add gets the next id*; existing Implement tests stay green.

## B. Prompt transparency
- [x] 2.1 Preview endpoints, `extraInstructions`, archive preview
  - **Implementation:**
    - `buildImplementPrompt` gets an optional `extraInstructions`; `RunnerOptions` carries it.
    - The preview endpoints build prompts through a shared `previewImplementPrompt(root, config, change, taskId, extra)` that the runner also uses for attempt 1.
    - `computeSpecMerge` exposes a dry-run for `POST …/archive/preview`.
  - **Files:** src/core/prompts.ts, src/core/runner.ts, src/core/runs.ts, src/server/app.ts, tests/server/prompt-preview.test.ts
  - **After:** 1.2
  - **Test plan:** `tests/server/prompt-preview.test.ts`: *Preview matches the real prompt* (plan and implement) and *Archive preview writes nothing*.
- [x] 2.2 View prompt modal and Extra instruction UI
  - **Implementation:** `PromptModal.tsx` (Copy, Esc), View prompt buttons on Plan/Implement/Retry, and the Extra instruction textarea with "Save to task".
  - **Files:** web/src/components/PromptModal.tsx, web/src/screens/ImplementScreen.tsx, web/src/screens/PlanScreen.tsx, web/src/screens/ReviewScreen.tsx, web/src/api.ts, tests/ui/prompt-preview.test.tsx
  - **After:** 2.1
  - **Test plan:** `tests/ui/prompt-preview.test.tsx`: the modal shows the mocked prompt and Copy writes it to the (mocked) clipboard; *Extra instruction sent*.

## C. Notifications
- [x] 3.1 Document title and opt-in notifications
  - **Implementation:** a `useRunSignals(run)` hook (title while running/finished, restored on `visibilitychange`), the Settings toggle (`ralph.notify`) with a permission request, and a notification on `run_finished` when the tab is hidden.
  - **Files:** web/src/runState.ts, web/src/screens/SettingsScreen.tsx, web/src/App.tsx, tests/ui/notifications.test.tsx
  - **Test plan:** `tests/ui/notifications.test.tsx`: *Title and notification* and *No notification when off* (a mocked `Notification`, plus permission denied).

## D. Theme and shortcuts
- [x] 4.1 Theme toggle and keyboard shortcuts
  - **Implementation:**
    - `data-theme` on `<html>`, with `styles.css` defining the dark variables under `:root[data-theme="dark"]` and the media query applying only when `data-theme` is absent or "system".
    - A global keydown handler that ignores editable targets, and a Shortcuts modal.
  - **Files:** web/src/App.tsx, web/src/styles.css, web/src/components/ShortcutsModal.tsx, tests/ui/theme-shortcuts.test.tsx
  - **Test plan:** `tests/ui/theme-shortcuts.test.tsx`: *Theme persists*, *Shortcut ignored while typing*, and Ctrl+Enter running on Implement when no input has focus.

## E. Previews
- [x] 5.1 Plan summary and archive preview list
  - **Implementation:** a Plan summary panel after a completed plan run (built from `getChange`), and the Archive dialog loading the archive preview.
  - **Files:** web/src/screens/PlanScreen.tsx, web/src/components/ArchiveDialog.tsx, web/src/api.ts, tests/ui/previews.test.tsx
  - **After:** 2.1
  - **Test plan:** `tests/ui/previews.test.tsx`: *Archive preview listed*, and the plan summary shows the task count and an "Open in editor" button.

## 6. Docs and final check
- [x] 6.1 README and full gate
  - **Implementation:** README sections for task editing, View prompt and Extra instruction, notifications, theme and shortcuts, and the new endpoints.
  - **Files:** README.md
  - **Test plan:** the full gate exits 0, and every scenario in this change maps to a passing test.

## 7. Manual (non-gating)
- [x] 7.1 Edit a real plan end to end
  - **Status:** marked done at the owner's request (2026-12-03); not run by hand. Covered by automated tests only.
  - **Implementation:** plan a small change, then edit, add, reorder and delete tasks in the UI, view the prompt, run one task with an extra instruction, and let the notification arrive with the tab in the background.
  - **Files:** openspec/changes/workflow-ux/tasks.md
  - **Test plan:** checklist recorded here: `tasks.md` stays well-formed (`git diff` shows only intended lines); the prompt shown matches the run log; the notification appears.
