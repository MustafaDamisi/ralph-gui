# runner (delta for improve-parallel-scheduling)

## ADDED Requirements

### Requirement: Planner writes scheduling hints
The bundled plan procedure MUST tell Claude to add, under every task, a `- **Files:** …` line listing the files or folders (ending in `/`) the task will create or change, and an `- **After:** …` line listing the task ids it depends on (omitted when there are none). It SHALL include an example with both lines. Plan prompts SHALL continue to grant no `Bash` tool.

#### Scenario: Plan prompt asks for hints
- **WHEN** a plan prompt is built
- **THEN** it contains "**Files:**", "**After:**" and an example task line followed by both hint lines
