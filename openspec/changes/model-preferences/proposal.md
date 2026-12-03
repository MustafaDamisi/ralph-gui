# Proposal: model-preferences

Source: `ralph-gui-improvement-notes.md` Section 10 (roadmap priority 9), including Section 6.3 #8 (Auto routing) as rewritten by 10.1. See `openspec/roadmap.md`.

## Why
The owner's rule (10.1): **no model is hardcoded to a role; the user's preference decides, and "not set" means Claude Code's default.** Today (verified in the code):
- One per-run picker choice is shared by Plan, Implement and Review through a single `localStorage` key (`ralph.model.<root>`), so changing it on Plan changes Implement too.
- Settings has free-text `model`/`reviewerModel` fields.
- There's no plan/implement/commit model per role and no routing.

## What
1. **Per-role preferences in config** (all optional, none defaulted): `planModel`, `implementModel`, `reviewerModel` (exists), `commitModel` (added by `ai-commit`), and Auto tiers `cheapModel`, `balancedModel`, `strongModel`. All are validated with `isValidModelId`. A test asserts that `DEFAULT_CONFIG` sets none of them.
2. **One resolver,** `resolveModel(role, { config, runOverride, task? })` in a new `src/core/models.ts`, used by the runner, plan, reviewer and commit runs; no copies elsewhere. It returns `{ model: string | undefined, source }`:
   - **Plan:** override → `planModel` → default.
   - **Implement:** override → `implementModel` → `model` (backward compatible) → default.
   - **Reviewer:** `reviewerModel` → the resolved Implement model for that task ("Same as Implement") → default.
   - **Commit:** override → `commitModel` → default.
3. **Auto routing (Implement only, opt-in):**
   - Chosen with `implementModel: "auto"` or the per-run picker "Auto".
   - Per task, the cheap tier applies when the task has `Files:` with at most 2 entries and none of the size keywords (refactor, migration, architecture, auth, payment) in its title or body; otherwise the balanced tier. This is a *size* heuristic, not a model assignment.
   - The strong tier only for "Use my strong model" on Retry from Review.
   - Unset tiers are skipped: cheap → balanced → default; strong → balanced → default. It never falls back to a hardcoded model.
4. **The model used per attempt** is recorded in `attempt_finished.model`, so History can compare models.
5. **Settings:** one dropdown per role (Claude Code default / Opus / Sonnet / Haiku / Custom…, plus Auto for Implement and "Same as Implement" for Reviewer), and the Auto tier group with the notes' hint text. It reuses a shared `ModelSelect` extracted from `ModelPicker`. Custom ids are validated in the UI before saving.
6. **Per-run pickers per role:** `localStorage` keys `ralph.model.plan.<root>`, `ralph.model.implement.<root>`, `ralph.model.review.<root>` and `ralph.model.commit.<root>`, each with a hint showing the resolved model and its source ("Using Sonnet (your Implement preference)", "Using Claude Code default (no preference set)", "Using Auto: your cheap model for this task").
7. **Retry dialog:** "Use my strong model for this retry (<model>)", disabled with "Set a strong model in Settings to use this" when unset; never labeled "Use Opus".
8. **Rejected model:** if the first Claude call of a run fails because of the model, the run fails with a message naming the model and its source and suggesting Settings. It never falls back to another model silently.

## Decisions
- **"Check models" is skipped** (the notes' 10.4.6 allows this if the CLI has no lightweight check). `claude --model <id> --version` prints the version without validating the model, so it would report everything as OK. A wrong id is caught clearly by item 8 instead.
- **`GET /api/config` adds `resolvedModels`** (`{ plan, implement, reviewer, commit }`, `null` = Claude Code default; `"auto"` when Auto is on) for the hints.
- **Auto is resolved in the runner** (it needs the task), not in the API layer.

## Non-goals
No model discovery from the API, no pricing table, no per-task manual model picker, no changes to the `opus`/`sonnet`/`haiku` aliases.

## Risks
- **Detecting "rejected because of the model" from CLI output is heuristic.** Mitigation: when the first attempt of a run errors and the stderr/result text mentions the model id or "model", attach the source-aware message; otherwise show the normal error. Never retry with a different model.
- **Existing tests assume the reviewer uses the run model.** That's still true under "Same as Implement"; tests asserting old behavior are updated and listed in the change notes.
