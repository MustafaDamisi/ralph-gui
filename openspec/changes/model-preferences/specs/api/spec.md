# api (delta for model-preferences)

## ADDED Requirements

### Requirement: Resolved models and strong retries
`GET /api/config` MUST add `resolvedModels: { plan, implement, reviewer, commit }`, each `{ model: string | null, source }` (`null` = Claude Code default; implement can be `"auto"`). `POST /api/runs` and `POST /api/plan` SHALL accept `model: "auto"` only for implement runs (400 for plan). `POST /api/reviews/:id/tasks/:taskId/retry` SHALL accept `useStrongModel: boolean`, resolved through the strong tier with its fallbacks.

#### Scenario: Resolved models reported
- **GIVEN** `.ralph/config.json` `{"planModel": "opus"}`
- **WHEN** `GET /api/config` is called
- **THEN** `resolvedModels.plan` is `{ model: "opus", source: "settings" }` and `resolvedModels.commit.model` is null

#### Scenario: Auto only for implement
- **WHEN** `POST /api/plan` is called with `model: "auto"`
- **THEN** the status is 400
