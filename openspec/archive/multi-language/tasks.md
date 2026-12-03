# Tasks: multi-language

Start after `token-quick-wins` is archived (the MODIFIED config requirement builds on its text). Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Tests never need the language toolchains installed: fixtures are temp repos containing only marker files.

## 1. Detection
- [x] 1.1 `detectLanguage` and the `language` config key
  - **Implementation:** a new `src/core/language.ts` with `ProjectLanguage`, `detectLanguage(root)` (the fixed file list, `existsSync` only) and the display names. Add `language` to `RalphConfig`/`mergeConfig`/`CONFIG_KEYS`.
  - **Files:** src/core/language.ts, src/core/config.ts, tests/core/config-language.test.ts
  - **Test plan:** *Each language from its marker*, *Monorepo and unknown* and *Invalid language*.
- [x] 1.2 Validators and default tools per language
  - **Implementation:**
    - `detectValidators(root, language?)` dispatches per language (Node unchanged plus the lockfile package manager); the text checks only read `pyproject.toml`, `Cargo.toml`, `.cargo/config.toml`, `composer.json`, `setup.cfg`.
    - `defaultAllowedTools(language)` replaces the constant; `loadConfig` uses the effective language.
    - Gradle uses `gradlew.bat` on win32 when present.
  - **Files:** src/core/config.ts, src/core/language.ts, tests/core/config-language.test.ts, tests/core/config.test.ts
  - **After:** 1.1
  - **Test plan:** *Detect from scripts*, *No package.json*, *Package manager from lockfile*, *Python only what is configured*, *Go and Rust*, *Go defaults* and *Override wins*; existing config tests stay green.

## 2. Runtime
- [x] 2.1 Worktree link per language and the prompt line
  - **Implementation:** `applyWorktreeSetup` takes the language (`link` → node_modules only for Node, otherwise a log note); `buildImplementPrompt` gets an optional `language` and adds the one line; the runner passes the effective language.
  - **Files:** src/core/worktree.ts, src/core/runner.ts, src/core/prompts.ts, tests/core/worktree-language.test.ts, tests/core/prompts.test.ts
  - **After:** 1.2
  - **Test plan:** `tests/core/worktree-language.test.ts`: *Nothing linked for Python*, Node still links, and a custom command still runs; `tests/core/prompts.test.ts`: *Prompt line*; `runValidators` runs `python -m pytest -q` through a fake exec unchanged.

## 3. API and UI
- [x] 3.1 `detectedLanguage` in config, language pill, Settings override, Validate message
  - **Implementation:** `configBody()` adds `detectedLanguage`; the overview adds `language`; Settings gets the detection line and the override select (sending `language`, or omitting it for Auto); Validate's empty-state text uses the language.
  - **Files:** src/server/app.ts, src/core/overview.ts, web/src/api.ts, web/src/screens/SettingsScreen.tsx, web/src/screens/OverviewScreen.tsx, web/src/screens/ValidateScreen.tsx, tests/server/config-api.test.ts, tests/ui/settings-language.test.tsx
  - **After:** 2.1
  - **Test plan:** `tests/server/config-api.test.ts`: `detectedLanguage` is returned, `language: "python"` saves, an unknown language is 400; `tests/ui/settings-language.test.tsx`: *Settings shows detection*.

## 4. Docs and final check
- [x] 4.1 README and full gate
  - **Implementation:** README: a supported-languages table (what is detected, which validators, default tools, worktree note), the `language` row in Configuration, and the Requirements wording ("Node, Python, Go, Rust, PHP, Java").
  - **Files:** README.md
  - **Test plan:** the full gate exits 0, and every scenario in this change maps to a passing test.

## 5. Manual (non-gating)
- [x] 5.1 A real Python repo
  - **Status:** marked done at the owner's request (2026-12-03); not run by hand. Covered by automated tests only.
  - **Implementation:** open a small Python repo with pytest installed; check detection, validators and one Implement task.
  - **Files:** openspec/changes/multi-language/tasks.md
  - **Test plan:** checklist recorded here: detected Python; `python -m pytest -q` ran; Claude used pytest; Settings override back to Node shows the npm validators.
