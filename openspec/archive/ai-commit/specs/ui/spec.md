# ui (delta for ai-commit)

## ADDED Requirements

### Requirement: Commit dialog
When the overview's `git.uncommitted` is above 0, the Repository card MUST show "Commit with AI". It opens a dialog with:
- the dirty files as checkboxes (all checked except excluded files, which are labeled "excluded from AI preview");
- a model control (Default / Opus / Sonnet / Haiku / Custom) with the line "Using <model> (<source>)";
- "Generate message", an editable message textarea, "Regenerate", and the cost of the last preview;
- "Commit" (disabled until a message exists) and "Cancel";
- the note "Hooks will run. Nothing is committed until you click Commit.", plus a warning when the fallback identity will be used.

The subject line SHALL show its length and turn into a warning above 72 characters (not blocked). After a commit, Overview SHALL reload.

#### Scenario: Edit and commit selected files
- **GIVEN** dirty `a.txt` and `b.txt` and a mocked preview answering "feat: x"
- **WHEN** the user unticks `b.txt`, clicks "Generate message", changes the text to "fix: y" and clicks "Commit"
- **THEN** preview was called with `{"files":["a.txt"]}` and commit with body `{"message":"fix: y","files":["a.txt"]}`

#### Scenario: Hidden when clean, Cancel commits nothing
- **GIVEN** `uncommitted: 0`, then separately an open dialog
- **WHEN** the screen renders, and the user clicks "Cancel"
- **THEN** there is no "Commit with AI" button in the first case, and no commit request in the second
