# archive Specification

## Purpose
Archiving a finished change: merging its spec deltas into `openspec/specs/` (all or nothing) and moving it to `openspec/archive/`.

_Introduced by change `add-developer-hub` (archived 2026-12-02)._

## Requirements

### Requirement: Spec delta merge
The system MUST merge a change's `specs/<domain>/spec.md` deltas into `openspec/specs/<domain>/spec.md`:
- `## ADDED Requirements`: append each requirement block. A new domain gets a spec file with `# <domain> Specification`, a `## Purpose` and `## Requirements`.
- `## MODIFIED Requirements`: replace the block with the same `### Requirement:` name.
- `## REMOVED Requirements`: delete the block with that name.

A block runs from its `### Requirement:` heading to the next one or the end of the file. Inside MODIFIED blocks, `**` emphasis SHALL be removed except for the scenario keywords `**GIVEN**`, `**WHEN**`, `**THEN**` and `**AND**`. The merge SHALL be computed for all domains in memory first. If any MODIFIED or REMOVED name is missing, an ADDED name already exists, or a MODIFIED/REMOVED targets a domain without a spec, it SHALL fail with an error naming the domain and requirement, and write nothing.

#### Scenario: Added, modified and removed
- **GIVEN** a spec with requirements A, B and C, and a delta that adds D, modifies B (with `**new text**` and `- **GIVEN** x`) and removes C
- **WHEN** the merge is computed
- **THEN** the result has A, B, D in that order; B's body contains `new text` without `**` and keeps `- **GIVEN** x`; C is gone

#### Scenario: New domain
- **GIVEN** a delta for domain `billing` that only has ADDED requirements and no existing spec
- **WHEN** the merge is computed
- **THEN** `openspec/specs/billing/spec.md` would start with `# billing Specification` and contain the requirements under `## Requirements`

#### Scenario: Missing target aborts everything
- **GIVEN** deltas for two domains where the second MODIFIES a requirement that does not exist
- **WHEN** the change is archived
- **THEN** it fails with an error naming that domain and requirement, and neither spec file nor the change folder has changed

### Requirement: Archive run
`POST /api/changes/:name/archive` MUST start a run of kind `archive` that:
1. Refuses (with `run_finished` status `failed` and an error listing them) if the change has open tasks that are not all listed in the request's `allowOpen` ids.
2. Refuses if `openspec/archive/<name>/` already exists.
3. Runs all validators. If any fails, it SHALL stop with status `failed` and change nothing.
4. Writes the merged specs.
5. Appends `  - **Status at archive (<YYYY-MM-DD>):** not done (allowed at archive).` under each allowed open task in `tasks.md`.
6. Moves the change folder to `openspec/archive/<name>/`.

It SHALL emit a `log` event per merged requirement (e.g. `api: MODIFIED Run endpoints`) and end with status `completed`. It SHALL NOT commit anything.

#### Scenario: Archive a finished change
- **GIVEN** change `demo` with all tasks done, a delta that adds one requirement, and passing validators
- **WHEN** the archive run finishes
- **THEN** its status is `completed`, `openspec/changes/demo` no longer exists, `openspec/archive/demo/tasks.md` exists, the spec contains the new requirement, and `git status` shows uncommitted changes (nothing was committed)

#### Scenario: Open tasks block archive
- **GIVEN** change `demo` with task 9.1 open
- **WHEN** archive is requested without `allowOpen`
- **THEN** the run status is `failed`, the error lists `9.1`, and nothing changed

#### Scenario: Allowed open task is recorded
- **GIVEN** change `demo` with task 9.1 open
- **WHEN** archive is requested with `allowOpen: ["9.1"]` and validators pass
- **THEN** the run completes and the archived `tasks.md` has the "Status at archive" line directly under the 9.1 task block

#### Scenario: Failing validators block archive
- **GIVEN** a validator that fails
- **WHEN** the archive run finishes
- **THEN** its status is `failed` and `openspec/changes/demo` and `openspec/specs/` are unchanged
