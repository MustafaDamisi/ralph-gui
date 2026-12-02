# runner (delta for add-reviewer-agent)

## ADDED Requirements

### Requirement: Result text captured
`runClaude`/`startClaude` MUST return the final `result` text of the stream (the `result` field of the `type: "result"` line) as `text` in the Claude result, or `undefined` when there is none.

#### Scenario: Text returned
- **GIVEN** a fake process that prints `{"type":"result","total_cost_usd":0.1,"is_error":false,"result":"final answer"}`
- **WHEN** the run finishes
- **THEN** the result's `text` is `final answer`
