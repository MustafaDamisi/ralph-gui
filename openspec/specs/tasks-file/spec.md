# tasks-file Specification

## Purpose
Reading and safely editing `tasks.md`, the single source of truth for a change's tasks.

_Introduced by change `build-ralph-gui` (archived 2026-12-02)._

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
