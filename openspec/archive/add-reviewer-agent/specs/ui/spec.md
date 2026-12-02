# ui (delta for add-reviewer-agent)

## ADDED Requirements

### Requirement: Reviewer in the UI
Settings MUST offer a "Reviewer" select (Off / Advisory / Blocking) and a "Reviewer model" field. The run output SHALL show each `review_result` as a line such as `Review 1.1 (attempt 2): changes requested, 1 high, 2 low`. The Review tab SHALL list a task's stored reviewer findings (severity pill, file:line, message) under its files.

#### Scenario: Findings in the Review tab
- **GIVEN** a mocked review session whose task 1.1 has `review: { verdict: "changes_requested", findings: [{ severity: "high", file: "src/a.ts", line: 3, message: "missing scenario X" }] }`
- **WHEN** the Review tab renders
- **THEN** the 1.1 row shows "high", "src/a.ts:3" and "missing scenario X"

#### Scenario: Review line in the log
- **WHEN** the Implement screen receives `review_result` with `changes_requested`, one `high` and two `low` findings for task 1.1 attempt 2
- **THEN** the output panel contains "Review 1.1 (attempt 2): changes requested, 1 high, 2 low"
