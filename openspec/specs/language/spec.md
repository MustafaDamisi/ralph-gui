# language Specification

## Purpose
Requirements introduced by change `multi-language`.

_Introduced by change `multi-language` (archived 2026-12-03)._

## Requirements

### Requirement: Language detection
`detectLanguage(root)` MUST return `{ language, marker, alsoDetected }` by checking, in this order, for files at the root only: Node `package.json`; Python `pyproject.toml`, `requirements.txt`, `pytest.ini`, `setup.py`, `Pipfile`; Go `go.mod`; Rust `Cargo.toml`; PHP `composer.json`; Java `pom.xml`, `build.gradle`, `build.gradle.kts`. The first match is `language` and its file is `marker`. Later matches are `alsoDetected`. No match gives `unknown`. Detection SHALL only check for and read files; it SHALL NOT run commands or recurse.

#### Scenario: Each language from its marker
- **GIVEN** six temp repos containing only `package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `composer.json` and `pom.xml` respectively
- **WHEN** each is detected
- **THEN** the languages are node, python, go, rust, php and java

#### Scenario: Monorepo and unknown
- **GIVEN** a repo with `package.json` and `pyproject.toml`, and an empty repo
- **WHEN** each is detected
- **THEN** the first is node with `alsoDetected: ["python"]`, and the second is `unknown`

### Requirement: Language config key
The config MUST accept an optional `language` (`node`, `python`, `go`, `rust`, `php`, `java`), which overrides detection. Other values SHALL be rejected with an error naming `language`. `GET /api/config` SHALL add `detectedLanguage` (`{ language, marker, alsoDetected }`) next to `detectedValidators`.

#### Scenario: Override wins
- **GIVEN** a repo with `package.json` and `.ralph/config.json` `{"language": "python"}`
- **WHEN** config is loaded
- **THEN** the validators are the Python ones and `GET /api/config` still reports `detectedLanguage.language: "node"`

#### Scenario: Invalid language
- **GIVEN** `{"language": "cobol"}`
- **WHEN** config is loaded
- **THEN** it throws mentioning "language"

### Requirement: Language in prompts and UI
The implement prompt MUST contain one line `Project language: <Name>. Use <validator tools> as configured.` when the language is not `unknown`. Overview SHALL show the language as a pill next to the branch. Settings SHALL show "Detected language: <Name> (from <marker>)" with an override select (Auto / Node / Python / Go / Rust / PHP / Java). Validate, when there are no validators, SHALL say "No validators found for <Name>: …" naming that language's usual config files.

#### Scenario: Prompt line
- **WHEN** an implement prompt is built for a Go repo
- **THEN** it contains "Project language: Go." exactly once

#### Scenario: Settings shows detection
- **GIVEN** a mocked config response with `detectedLanguage: { language: "python", marker: "pyproject.toml" }`
- **WHEN** Settings renders
- **THEN** the text "Detected language: Python (from pyproject.toml)" is shown
