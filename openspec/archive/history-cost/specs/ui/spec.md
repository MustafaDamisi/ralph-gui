# ui (delta for history-cost)

## ADDED Requirements

### Requirement: History search and detail
The History tab MUST show:
- a search box and filters (Change, Kind, Status, Model, From, To), persisted in `localStorage` per repo;
- sortable Started/Cost/Duration headers, Prev/Next pagination with "Showing X–Y of Z";
- a stats strip (success rate, average cost per completed task, total runs, cost by model as a short list), and the existing totals card plus "This change" when a change filter is set.

Selecting a run SHALL open a detail panel with the task breakdown (cost, attempts, duration, tokens when known), validator failures, reviewer verdicts, the log replay, "Export" (CSV/JSON of the current filter) and "Delete run" (with confirmation). Output that was cut SHALL show "Output truncated". "No runs match these filters" with "Clear filters" SHALL be distinct from "No runs yet".

#### Scenario: Filters call the API
- **WHEN** the user types "landing" in search and picks Status "blocked"
- **THEN** fetch was called with a `/api/history?` URL containing `q=landing` and `status=blocked`

#### Scenario: Detail shows the breakdown
- **GIVEN** a mocked history whose run has a `tasksBreakdown` with task 1.2 at $0.40 over 3 attempts
- **WHEN** the run is selected
- **THEN** the detail panel shows "1.2", "$0.40" and "3"

#### Scenario: Empty states
- **GIVEN** a mocked empty result with `totalCount: 0` while a filter is active
- **WHEN** History renders
- **THEN** it shows "No runs match these filters" and a "Clear filters" button
