# workspace (delta for add-reviewer-agent)

## ADDED Requirements

### Requirement: Reviewer settings
The config MUST accept `reviewer` (`"off"` | `"advisory"` | `"blocking"`, default `"off"`) and an optional `reviewerModel` (a model id as accepted for runs). Other values SHALL be rejected with an error naming the key. Both keys SHALL be accepted by `writeConfig`.

#### Scenario: Defaults and validation
- **GIVEN** no config, and separately `{"reviewer": "strict"}`
- **WHEN** config is loaded
- **THEN** the first has `reviewer: "off"`, and the second throws an error mentioning "reviewer"
