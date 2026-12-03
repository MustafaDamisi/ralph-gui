# ui (delta for model-preferences)

## MODIFIED Requirements

### Requirement: Model picker
Plan, Implement and the Review retry form MUST show a model control with the options "Default (<configured model or Claude Code default>)", "Opus", "Sonnet", "Haiku" and "Custom…" (which shows a text field)**, plus "Auto" on Implement**. Non-default choices SHALL send `model` (`opus`, `sonnet`, `haiku`, **`auto`** or the custom text) with the run request, and the default sends no `model`. The last choice SHALL be remembered in `localStorage` per workspace root **and per role (`ralph.model.plan.<root>`, `ralph.model.implement.<root>`, `ralph.model.review.<root>`, `ralph.model.commit.<root>`), so changing one screen's choice never changes another's. Under each picker a hint SHALL show the resolved model and its source, from `resolvedModels` in `GET /api/config`.** History rows SHALL show the run's model, or "default".

#### Scenario: Haiku for a run
- **GIVEN** the Implement screen with open tasks 1.1 and 1.2
- **WHEN** the user picks "Haiku" and clicks "Run"
- **THEN** the request body is `{"change":"demo","taskIds":["1.1","1.2"],"mode":"single","model":"haiku"}`
- **AND** after re-rendering the screen for the same root, "Haiku" is still selected

#### Scenario: Roles are independent
- **WHEN** the user picks "Opus" on Plan
- **THEN** Implement's picker still shows its own previous choice, and `localStorage` has `ralph.model.plan.<root>` set while `ralph.model.implement.<root>` is unchanged

#### Scenario: Hint shows the source
- **GIVEN** `resolvedModels.implement` is "sonnet" coming from Settings
- **WHEN** Implement renders with the Default choice
- **THEN** the hint reads "Using sonnet (your Implement preference)"

## ADDED Requirements

### Requirement: Model preferences in Settings
Settings MUST show one dropdown each for Plan, Implement (with Auto), Reviewer (with "Same as Implement" as its default) and AI Commit, plus an "Auto routing — my models" group (Cheap, Balanced, Strong), shown when Implement is Auto. The group SHALL include the hint "Auto picks from the three models above. Set them to the models you want to pay for. If you leave one empty, Auto skips that tier." Every dropdown SHALL have "Claude Code default" first and "Custom…" with a text field validated in the UI before saving. The Review retry form SHALL offer "Use my strong model for this retry (<model>)", disabled with "Set a strong model in Settings to use this" when no strong model is set.

#### Scenario: Dropdowns instead of free text
- **WHEN** Settings renders
- **THEN** there are selects labeled "Plan model", "Implement model", "Reviewer model" and "AI Commit model", and no free-text model inputs unless "Custom…" is chosen

#### Scenario: Invalid custom id blocked in the UI
- **WHEN** the user picks Custom for Plan, types "a b" and clicks Save
- **THEN** an inline error is shown and no `PUT /api/config` is sent

#### Scenario: Strong model retry label
- **GIVEN** `strongModel` unset
- **WHEN** the retry form opens
- **THEN** the "Use my strong model" checkbox is disabled with "Set a strong model in Settings to use this"
