# tasks-file (delta for workflow-ux)

## ADDED Requirements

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
