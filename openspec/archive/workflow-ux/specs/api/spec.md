# api (delta for workflow-ux)

## ADDED Requirements

### Requirement: Task endpoints
The API MUST provide:
- `PATCH /api/changes/:name/tasks/:taskId` with `{ title?, body? }`
- `POST /api/changes/:name/tasks` with `{ title, body?, section? }` → 201 with the created task
- `DELETE /api/changes/:name/tasks/:taskId`, refused with 400 for a done task or a task in a pending review session
- `POST /api/changes/:name/tasks/:taskId/move` with `{ direction: "up" | "down" }`

All of them return 400 for invalid input, 404 for an unknown change or task, and 409 while any run is active. Responses SHALL include `warnings` for unknown `After:` ids, for dependents of a deleted task, and for an order that contradicts `After:`.

#### Scenario: Edit refused while running
- **GIVEN** an active run
- **WHEN** `PATCH /api/changes/demo/tasks/1.1` is called
- **THEN** status is 409 and `tasks.md` is unchanged

#### Scenario: Delete warns about dependents
- **GIVEN** task 2.1 with `After: 1.1`
- **WHEN** `DELETE /api/changes/demo/tasks/1.1` is called
- **THEN** status is 200 and `warnings` mention "2.1"

### Requirement: Prompt preview and extra instructions
`POST /api/plan/preview` with `{ idea }` → `{ prompt }`, and `POST /api/runs/preview` with `{ change, taskIds, mode, extraInstructions? }` → `{ prompt, taskId }` (the first selected open task), MUST use the same prompt builders and inputs as real runs. `POST /api/runs` SHALL accept `extraInstructions` (a string, at most 4,000 characters), which is appended as "## Extra instructions for this run" to every implement prompt of that run and never written to `tasks.md`. `POST /api/changes/:name/archive/preview` SHALL return the dry-run merge log without writing anything.

#### Scenario: Preview matches the real prompt
- **GIVEN** the same change, task and `extraInstructions` "prefer small functions"
- **WHEN** `POST /api/runs/preview` is called and then a real run starts
- **THEN** the previewed prompt equals, byte for byte, the prompt the fake Claude received on attempt 1 (and the same holds for a plan preview vs. a plan run)

#### Scenario: Archive preview writes nothing
- **WHEN** `POST /api/changes/demo/archive/preview` is called
- **THEN** it returns lines like "demo: ADDED X", and `openspec/specs` and the change folder are unchanged
