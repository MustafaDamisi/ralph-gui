# tasks-file (delta for improve-parallel-scheduling)

## ADDED Requirements

### Requirement: Task hints
`parseTasks` MUST read optional hints from a task's body:
- A line `- **Files:** <list>`: comma-separated paths, each trimmed and stripped of surrounding backticks, with `\` turned into `/` and a leading `./` removed. These are returned as `files`.
- A line `- **After:** <list>`: comma-separated task ids matching the task id format. These are returned as `after`.

Tasks without such lines SHALL have no `files`/`after` fields. Invalid entries (empty, or ids not matching the format) SHALL be dropped.

#### Scenario: Hints parsed
- **GIVEN** a task body with `  - **Files:** \`site/styles.css\`, ./tests/, site\\index.html` and `  - **After:** 1.1, 2.3, nope`
- **WHEN** `parseTasks` is called
- **THEN** the task has `files: ["site/styles.css", "tests/", "site/index.html"]` and `after: ["1.1", "2.3"]`

#### Scenario: No hints
- **WHEN** a task has only Implementation and Test plan lines
- **THEN** it has neither `files` nor `after`
