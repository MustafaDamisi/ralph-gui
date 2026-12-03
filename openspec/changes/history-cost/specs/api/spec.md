# api (delta for history-cost)

## ADDED Requirements

### Requirement: History query endpoints
`GET /api/history` MUST accept the filters from the history spec and return `{ runs, totals, totalCount }`. Without parameters it SHALL behave as today (newest 50 runs with totals, plus `totalCount`). A bad date, a bad sort or `limit` above 200 SHALL return 400. The API SHALL also provide `GET /api/history/export?format=csv|json&<filters>` (with `Content-Disposition: attachment`), `GET /api/history/stats?<filters>`, and `DELETE /api/runs/:id` (404 when unknown, 409 when it is the active run).

#### Scenario: Validation
- **WHEN** `/api/history` is called with `from=yesterday`, with `sort=size`, and with `limit=500`
- **THEN** each returns 400

#### Scenario: Export download
- **WHEN** `GET /api/history/export?format=csv` is called
- **THEN** the status is 200, `Content-Type` starts with `text/csv`, and `Content-Disposition` names a `.csv` file
