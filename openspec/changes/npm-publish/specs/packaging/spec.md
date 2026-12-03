# packaging (delta for npm-publish)

## ADDED Requirements

### Requirement: Package metadata
`package.json` MUST have `description`, `repository` (git URL of the GitHub repo), `homepage`, `bugs`, `author`, `keywords`, `license: "MIT"`, `bin.ralph-gui: "dist/bin/ralph-gui.js"`, `files: ["dist"]`, `engines.node: ">=20"`, and `scripts.prepublishOnly` running typecheck, test, lint and build in that order. It SHALL NOT have `postinstall`, `prepublish` or `preferGlobal`.

#### Scenario: Metadata complete
- **WHEN** the packaging test reads `package.json`
- **THEN** all listed fields are present with those values, `prepublishOnly` contains "typecheck", "test", "lint" and "build", and the forbidden fields are absent

### Requirement: Package contents
After `npm run build`, `npm pack --dry-run --json` MUST list `dist/bin/ralph-gui.js`, `dist/src/cli.js`, `dist/web/index.html`, at least one `dist/web/assets/` file, `package.json`, `README.md` and `LICENSE`, and SHALL NOT list any path under `src/`, `web/src/`, `tests/`, `openspec/` or `.ralph/`. CI SHALL run the same check.

#### Scenario: Pack list
- **GIVEN** a fresh build
- **WHEN** the packaging test runs `npm pack --dry-run --json`
- **THEN** the required files are present and none of the forbidden paths are

### Requirement: Publish workflow
`.github/workflows/publish.yml` MUST run only on tags matching `v*.*.*`, fail before publishing when the tag differs from `v` + the `package.json` version, run `npm ci`, typecheck, lint, test, build and `npm pack --dry-run`, then publish with `--access public`, using `secrets.NPM_TOKEN` (never a token in the file).

#### Scenario: Workflow shape
- **WHEN** the packaging test reads the workflow file
- **THEN** it triggers on `v*.*.*` tags, contains the tag/version check, runs the gate steps before `npm publish`, and references `secrets.NPM_TOKEN` with no literal token
