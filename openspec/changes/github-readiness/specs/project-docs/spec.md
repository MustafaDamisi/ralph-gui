# project-docs (delta for github-readiness)

## ADDED Requirements

### Requirement: License
The repo root MUST contain `LICENSE` with the standard MIT license text and the line `Copyright (c) 2026 Mustafa Damisi`. `package.json` `license` SHALL be `MIT`, and the README SHALL end with a "License" section saying "MIT — see LICENSE".

#### Scenario: License consistent
- **WHEN** the readiness test reads `LICENSE`, `package.json` and `README.md`
- **THEN** LICENSE starts with "MIT License" and contains the copyright line, `package.json` license is "MIT", and the README contains "## License" and a link to `LICENSE`

### Requirement: README first screen
Before its Requirements section, the README MUST contain the one-line description, the Implement screenshot image (`docs/screenshots/03-implement.png`) and a "Quick start" with at most 5 command lines linking to the full install section. The CI and License badges SHALL be present only once a green CI run is recorded in this change's `tasks.md`.

#### Scenario: Top of README
- **WHEN** the readiness test reads the README up to "## Requirements"
- **THEN** it contains "03-implement.png" and "Quick start", and the Quick start code block has at most 5 lines

### Requirement: Changelog and contributing guide
The repo MUST contain `CHANGELOG.md` with a `## 0.1.0` entry, and `CONTRIBUTING.md` covering `npm run dev`, `npm test`, `npm run test:e2e`, the OpenSpec change workflow (`openspec/changes/<name>/`) and the requirement that typecheck, test and lint be green.

#### Scenario: Files present
- **WHEN** the readiness test runs
- **THEN** `CHANGELOG.md` contains "## 0.1.0", and `CONTRIBUTING.md` contains "npm run dev", "npm test", "openspec/changes" and "lint"

### Requirement: Screenshots
`docs/screenshots/` MUST contain `01-overview.png`, `02-plan.png`, `03-implement.png`, `04-review.png` and `05-history.png`, each a PNG under 500 KB, plus a `README.md` of at most 10 lines describing how to retake them. The README SHALL link all five.

#### Scenario: Screenshots present and small
- **GIVEN** the screenshot files exist
- **WHEN** the readiness test runs
- **THEN** each of the five files starts with the PNG signature and is under 500 KB, and the README links all five
