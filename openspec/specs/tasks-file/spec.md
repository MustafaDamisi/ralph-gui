# tasks-file Specification

## Purpose
Reading and safely editing `tasks.md`, the single source of truth for a change's tasks.

_Introduced by change `build-ralph-gui` (archived 2026-12-02)._ _Updated by `workflow-ux` (2026-12-03)._

## Requirements

### Requirement: Parse tasks.md
The system MUST expose `parseTasks(markdown)` returning a list of tasks for each line matching `- [ ] <id> <title>` or `- [x] <id> <title>` (case-insensitive `x`), where `<id>` is a dotted number like `1.1`. Each task SHALL have `id`, `title`, `done`, `line` (0-based) and `body`: the indented lines under it up to the next task or heading. Headings (`## …`) SHALL set a `section` field on the tasks that follow.

#### Scenario: Mixed tasks
- **GIVEN** markdown with `## 1. Setup`, `- [x] 1.1 Scaffold`, an indented line `  - **Test plan:** run npm test`, then `- [ ] 1.2 Add parser`
- **WHEN** `parseTasks` is called
- **THEN** it returns 2 tasks: `1.1` done with section "1. Setup" and a body containing "Test plan"; `1.2` not done

#### Scenario: Non-task checkboxes ignored
- **GIVEN** a line `- [ ] no id here`
- **WHEN** `parseTasks` is called
- **THEN** that line produces no task

### Requirement: Tick a task safely
The system MUST expose `setTaskDone(markdown, id, done)` that changes only the checkbox character on that task's line and returns the new markdown. All other bytes, including line endings (`\n` or `\r\n`), SHALL be unchanged. An unknown id SHALL throw.

#### Scenario: Tick preserves everything else
- **GIVEN** a CRLF tasks file with tasks 1.1 (open) and 1.2 (open)
- **WHEN** `setTaskDone(md, "1.2", true)` is called
- **THEN** only the `[ ]` on the 1.2 line becomes `[x]`
- **AND** the output still uses `\r\n` and is otherwise identical

#### Scenario: Unknown id
- **WHEN** `setTaskDone(md, "9.9", true)` is called
- **THEN** it throws an error containing "9.9"

### Requirement: Restore checkbox state
The system MUST expose `restoreCheckboxes(before, after)` that returns `after` with every task's checkbox reset to its state in `before` (matched by id), leaving all other edits in `after` intact. This SHALL be used so that only the runner decides which tasks are done.

#### Scenario: Claude ticked a box
- **GIVEN** `before` has 1.1 open, and `after` has 1.1 ticked plus an extra note line added
- **WHEN** `restoreCheckboxes(before, after)` is called
- **THEN** 1.1 is open again and the note line is kept

### Requirement: Task editing helpers
`src/core/tasks-file.ts` MUST provide:
- `updateTask(md, id, { title?, body? })`
- `insertTask(md, { title, body?, section? })` → `{ markdown, id }`
- `deleteTask(md, id)`
- `moveTask(md, id, "up" | "down")`

A task block is the task line plus its indented body lines. Each helper SHALL change only the affected block(s) and keep every other byte, including line endings and the checkbox state of a moved task. `insertTask` SHALL append the new open task after the last task of the given section with the next id. Unknown ids SHALL throw an error naming the id, and an empty title SHALL be rejected.

#### Scenario: Edit keeps everything else
- **GIVEN** a CRLF `tasks.md` with tasks 1.1 and 1.2, where 1.2 has `Files:` and `After:` lines
- **WHEN** `updateTask(md, "1.1", { title: "New title" })` runs
- **THEN** only line 1.1's title changed, the file still uses `\r\n`, and 1.2's hints parse the same

#### Scenario: Insert gets the next id
- **GIVEN** section `## 2. Build` with tasks 2.1 and 2.3, and an empty section `## 3. Docs`
- **WHEN** a task is inserted into section 2, then one into section 3
- **THEN** the ids are 2.4 and 3.1, both open, each placed after its section's last task

#### Scenario: Move and delete
- **GIVEN** tasks 1.1 (done, with a body) and 1.2
- **WHEN** 1.1 is moved down, then 1.2 is deleted
- **THEN** after the move 1.2 comes first and 1.1 is still `[x]` with its body; after the delete only 1.1 remains
