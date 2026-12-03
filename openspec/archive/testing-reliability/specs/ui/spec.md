# ui (delta for testing-reliability)

## ADDED Requirements

### Requirement: Truncation and reconnect
When a diff or log response has `truncated: true`, the UI MUST show "Output truncated — download the full log" with a link to `fullUrl`. When a run or terminal EventSource errors, the client SHALL reconnect once from the last seen `seq`/`from`. If that also fails, it SHALL show "Connection lost" with a "Reconnect" button. Settings SHALL offer "Prune orphan worktrees" and "Prune old runs" buttons that show what was removed.

#### Scenario: One automatic retry
- **GIVEN** a run stream whose first EventSource errors after event seq 4
- **WHEN** the error fires
- **THEN** a second EventSource is created whose URL or `Last-Event-ID` resumes after seq 4, and no "Connection lost" is shown

#### Scenario: Give up after one retry
- **WHEN** the second EventSource also errors
- **THEN** "Connection lost" and a "Reconnect" button are shown
