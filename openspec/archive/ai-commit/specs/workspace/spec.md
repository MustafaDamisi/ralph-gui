# workspace (delta for ai-commit)

## ADDED Requirements

### Requirement: Commit model setting
The config MUST accept an optional `commitModel` (a model id as accepted for runs, no default). It SHALL be rejected with an error naming the key when invalid, and accepted by `writeConfig`.

#### Scenario: Optional, validated
- **GIVEN** no config, then `{"commitModel": "haiku"}`, then `{"commitModel": "a b"}`
- **WHEN** config is loaded
- **THEN** the first has no `commitModel`, the second has `haiku`, and the third throws mentioning "commitModel"
