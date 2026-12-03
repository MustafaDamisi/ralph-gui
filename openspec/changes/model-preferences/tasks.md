# Tasks: model-preferences

Start after `ai-commit` is archived (it adds `commitModel`, which this change folds into `resolveModel`). Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Tests never spawn the real `claude` and never use the network.

## 1. Core
- [ ] 1.1 Config keys and `resolveModel`
  - **Implementation:** add `planModel`, `implementModel` (also `"auto"`), `cheapModel`, `balancedModel` and `strongModel` to `RalphConfig`/`mergeConfig`/`CONFIG_KEYS`, all undefined by default; `src/core/models.ts` with `resolveModel` and `autoTier(task)`.
  - **Files:** src/core/config.ts, src/core/models.ts, tests/core/models.test.ts, tests/core/config.test.ts
  - **Test plan:** *Order per role*, *Reviewer same as implement*, *Defaults stay unset* and *Invalid tier rejected*.
- [ ] 1.2 Use `resolveModel` everywhere; Auto per task; model in `attempt_finished`
  - **Implementation:**
    - `runner.ts` (implement per task, reviewer), `runs.ts` (plan, commit message) and `review.ts` `prepareRetry` (`useStrongModel`) call `resolveModel`; remove the inline `options.model ?? config.model` copies.
    - Add `model` to `attempt_finished`.
    - The rejected-model detection on the first call produces the source-aware error.
  - **Files:** src/core/runner.ts, src/core/runs.ts, src/core/review.ts, src/core/events.ts, tests/core/models.test.ts, tests/core/runner.test.ts
  - **After:** 1.1
  - **Test plan:** *Only cheap and balanced set*, *No tiers set* and *Typo in Settings*; existing runner and reviewer tests are updated where they asserted old behavior (listed here).

## 2. API
- [ ] 2.1 `resolvedModels`, `auto`, `useStrongModel`
  - **Implementation:** `configBody()` adds `resolvedModels`; validate `model: "auto"` per endpoint; the retry body accepts `useStrongModel`.
  - **Files:** src/server/app.ts, tests/server/config-api.test.ts
  - **After:** 1.2
  - **Test plan:** *Resolved models reported* and *Auto only for implement*; an invalid `planModel` save is 400.

## 3. UI
- [ ] 3.1 Per-role pickers with hints
  - **Implementation:** extract `ModelSelect` from `ModelPicker`; `useModelChoice(root, role)` with per-role keys (migrating an old shared key's value into the implement key once); the hint from `resolvedModels`; Auto on Implement only.
  - **Files:** web/src/components/ModelPicker.tsx, web/src/screens/PlanScreen.tsx, web/src/screens/ImplementScreen.tsx, web/src/screens/ReviewScreen.tsx, web/src/components/CommitDialog.tsx, web/src/api.ts, tests/ui/model-picker.test.tsx
  - **After:** 2.1
  - **Test plan:** *Haiku for a run*, *Roles are independent* and *Hint shows the source*.
- [ ] 3.2 Settings dropdowns, Auto group, strong-model retry
  - **Implementation:** Settings uses `ModelSelect` per role plus the Auto group and hint, with UI validation of custom ids; the retry form gets the strong-model checkbox.
  - **Files:** web/src/screens/SettingsScreen.tsx, web/src/screens/ReviewScreen.tsx, tests/ui/model-picker.test.tsx
  - **After:** 3.1
  - **Test plan:** *Dropdowns instead of free text*, *Invalid custom id blocked in the UI* and *Strong model retry label*.

## 4. Docs and final check
- [ ] 4.1 README and full gate
  - **Implementation:** README "Choosing models": per-role preferences, the resolution order, Auto tiers (the size heuristic stated as such), the retry strong model, why there's no "Check models" button, and the Configuration rows.
  - **Files:** README.md
  - **Test plan:** the full gate exits 0, and every scenario in this change maps to a passing test.

## 5. Manual (non-gating)
- [ ] 5.1 Auto run with the user's own tiers
  - **Implementation:** set Cheap = haiku and Balanced = sonnet, run a change with small and large tasks in Auto, then check History per attempt.
  - **Files:** openspec/changes/model-preferences/tasks.md
  - **Test plan:** checklist recorded here: small tasks used haiku, the others sonnet; no model was used that wasn't set; a typo'd model fails with the source-aware message.
