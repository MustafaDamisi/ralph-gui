# Proposal: multi-language

Source: `ralph-gui-improvement-notes.md` Section 7 (roadmap priority 4). See `openspec/roadmap.md`.

## Why
The README says "any repository", but only npm projects really work (verified in `config.ts`/`worktree.ts`):
- validators come only from `package.json` scripts as `npm run <name>`;
- the default `allowedTools` grant only npm/vitest shell commands;
- `worktreeSetup: "link"` only links `node_modules`;
- prompts never name the language.

A Python, Go, Rust, PHP or Java repo gets no validators and npm-only tools.

## What
1. **`detectLanguage(root)`**: file-based, read-only, root folder only, first match wins. The order is Node (`package.json`), Python (`pyproject.toml`, `requirements.txt`, `pytest.ini`, `setup.py`, `Pipfile`), Go (`go.mod`), Rust (`Cargo.toml`), PHP (`composer.json`), Java (`pom.xml`, `build.gradle`, `build.gradle.kts`), else `unknown`. Other matched languages are reported as "also detected".
2. **Validators per language** (the table in notes 7.3), never inventing a command whose tool or config isn't present:
   - **Node:** unchanged, except the package manager comes from the lockfile (`pnpm-lock.yaml` → `pnpm run`, `yarn.lock` → `yarn`, `bun.lockb`/`bun.lock` → `bun run`, else `npm run`).
   - **Python:**
     - pytest (if `pytest.ini`, or `pyproject.toml` mentions pytest) else unittest;
     - ruff (if `ruff.toml`, or `pyproject.toml` mentions ruff) else flake8 (if `.flake8`/`setup.cfg` mentions it);
     - mypy (if `mypy.ini`, or `pyproject.toml` mentions mypy).
   - **Go:** `go test ./...`, `go vet ./...` (lint), `go build ./...`.
   - **Rust:** `cargo test`, `cargo clippy -- -D warnings` (only if `Cargo.toml` or `.cargo/config.toml` mentions clippy), `cargo build`.
   - **PHP:** phpunit (if `phpunit.xml`) else `composer test` (if that script exists); phpstan (if `phpstan.neon`).
   - **Java:** Maven `mvn test` / `mvn package -DskipTests`; Gradle `./gradlew test` / `./gradlew build -x test`; lint only if a checkstyle/spotbugs config exists.
3. **Default `allowedTools` per language** (notes 7.4). Node's list is unchanged, and no list ever contains a bare `Bash`/`Bash(*)`.
4. **`language` config key:** an optional override. A manual `validators` list still wins over everything.
5. **Worktrees:** `worktreeSetup: "link"` links `node_modules` for Node only. For other languages it does nothing and logs why (a `.venv` has absolute paths; Go/Rust/Java/PHP caches are global). Custom setup commands are unchanged.
6. **Prompts and UI:**
   - The implement prompt gets one line, "Project language: <Lang>. Use <tools> as configured."
   - Overview shows a language pill.
   - Settings shows "Detected language: Python (from pyproject.toml)" with an override dropdown.
   - Validate's empty message names the language.

## Non-goals
No toolchain installs, containers, multi-language runs, or languages beyond these six.

## Risks
- **Wrong detection in monorepos.** Mitigation: Node first (the notes' rule), "also detected" shown, and a one-click override in Settings.
- **"Mentions pytest" text checks are heuristics.** They only ever *add* a validator when the tool's own config is present; a missing validator shows the language-specific "No validators found…" message pointing to `validators` in config.
- **`./gradlew` on Windows** needs `gradlew.bat`. Mitigation: on win32 use `gradlew.bat` when it exists; validators run through the shell as today.

## Implementation notes
- `src/core/language.ts` holds detection, per-language validators, default tools and the prompt line; `src/core/language-names.ts` holds the names and the "No validators found for …" message without Node imports, so the web UI uses the same text.
- `RalphConfig` keeps the user's `language` override and adds the resolved `projectLanguage` (not a setting). `mergeConfig(raw, detected, detectedLanguage = 'unknown')` keeps its old two-argument form; unknown repos keep today's Node defaults.
- `GET /api/config` returns `detectedValidators` and `defaults.allowedTools` for the effective language (the override when set), so Settings never writes the tool list just because the language changed. Validators are re-detected after Save, not live while the dropdown changes.
- Java: Gradle uses `gradlew.bat` on Windows when present, `./gradlew` when present, else `gradle`. Lint is detected from a checkstyle config only (spotbugs is left for later).
- The Validate run's log line and the Validate tab both use the language-specific message.
