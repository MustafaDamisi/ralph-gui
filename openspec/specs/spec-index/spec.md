# spec-index Specification

## Purpose
Parsing `openspec/specs/` into domains, requirements and scenarios for browsing.

_Introduced by change `add-developer-hub` (archived 2026-12-02)._

## Requirements

### Requirement: Spec index
The system MUST parse each `<root>/openspec/specs/<domain>/spec.md` into `{ domain, purpose?, requirements: [{ name, scenarios: [name] }] }`, where requirements come from `### Requirement: <name>` headings and scenarios from `#### Scenario: <name>` headings under them. It SHALL list domains sorted by name, with requirement and scenario counts, and SHALL return `[]` when `openspec/specs/` does not exist. A domain name SHALL be a single folder name; anything else is not found.

#### Scenario: Index of a spec
- **GIVEN** `openspec/specs/api/spec.md` with a `## Purpose` line "HTTP API", requirements "Local-only server" (1 scenario) and "Run endpoints" (3 scenarios)
- **WHEN** the index is built
- **THEN** the `api` domain has `purpose: "HTTP API"`, 2 requirements, 4 scenarios, and "Run endpoints" lists its 3 scenario names in order

#### Scenario: No specs folder
- **WHEN** the index is built for a workspace without `openspec/specs/`
- **THEN** it is `[]`

#### Scenario: Unsafe domain
- **WHEN** the domain `../../package.json` is requested
- **THEN** it is reported as not found
