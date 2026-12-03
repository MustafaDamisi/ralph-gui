# Proposal: token-quick-wins

Source: `ralph-gui-improvement-notes.md` Section 6.2 (roadmap priority 1), adjusted by Section 10.1. Part of the roadmap in `openspec/roadmap.md`.

## Why
Section 6.1 of the notes traces where tokens go today (verified against the code):
- The implement prompt tells Claude to run every validator itself ("Run them yourself before finishing"), then the runner runs them all again. Full `npm test`/`build` output floods Claude's context on every attempt.
- `runValidators` keeps going after the first failure, so `test`/`lint`/`build` run even when `typecheck` already failed, and their output is fed back as noise.
- Nothing asks Claude to be brief, so every attempt pays for explanations and summaries.
- `maxAttemptsPerTask` defaults to 5, but a task that fails 3 times with the same prompt rarely passes on attempts 4–5.
- The reviewer gets up to 60,000 characters of diff, regardless of which files the task was meant to touch.

## What
1. **Claude stops running the full validator suite.** The implement prompt says: run only the single most relevant test for the files you changed; the runner runs typecheck/test/lint/build afterwards. Validator commands are still listed, as "what the runner will run".
2. **Fail-fast validators** in implement runs: stop at the first failing validator. New config key `failFastValidators` (default `true`). The Validate tab and Archive keep running all validators (the user wants the full picture there).
3. **Terse instruction** in the implement, conflict-resolution, plan and reviewer prompts (one fixed line, the same everywhere).
4. **`maxAttemptsPerTask` default 5 → 3.** Still configurable up to any positive integer.
5. **Smaller, focused reviewer diff:** at most 15,000 characters. When the task has `Files:` hints, only hunks for those paths are included and other changed files are listed by name. Truncation tells the reviewer which files to `Read`.

## Decisions
- **Dropped: "reviewer defaults to Haiku" (6.2 #1).** Section 10.1 of the notes forbids hardcoded model defaults ("I want it by user preference"). The reviewer keeps today's fallback (the run's model, which 10.4.3 calls "Same as Implement"). Choosing a cheaper reviewer model is the user's call in Settings and gets a proper UI in `model-preferences`.
- **`--verbose` stays.** 6.1 #7 lists it as a cost, but Claude Code requires `--verbose` with `--output-format stream-json` in `-p` mode, and Ralph's live output depends on stream-json. It affects what the CLI streams to Ralph, not what Claude writes.
- **The test-command hint stays language-neutral** ("the single most relevant test for the files you changed"), so it doesn't hardcode `npx vitest` before `multi-language` lands.

## Measuring (notes 6.5)
Token counts aren't captured until `history-cost`, so the before/after numbers are recorded by hand in `tasks.md` (task 1.1 and 6.1): the same 3 tasks (small/medium/large) on a scratch repo, recording cost per task, attempts per task and pass/fail. Target: ≥ 30% lower cost with no increase in `blocked`/`failed`. If cost drops but quality drops too, the responsible change is reverted and the reason noted.

## Non-goals
- Model routing, context pruning, repeated-failure detection, caching (`token-context-pruning`, `model-preferences`).
- Changing the `runBudgetUsd` default ($5) or removing the reviewer.

## Risks
- **Claude submits work without running tests**, and more attempts fail. Mitigation: it still runs the most relevant test; the runner's validators remain the gate; measured before/after.
- **Fail-fast hides later failures**, so a fix for typecheck reveals a test failure on the next attempt. Accepted for implement runs (each failure is still reported); the Validate tab shows everything.
- **A lower attempt cap blocks tasks that would have passed on attempt 4–5.** Mitigation: measured; users can raise it back.

## Implementation notes
- The only existing test that assumed the old default of 5 attempts was `tests/core/config.test.ts` *Defaults without config* (now 3). Runner tests set `maxAttemptsPerTask` explicitly where it matters.
- The terse line is added in `buildPlanPrompt` (after the bundled plan procedure) rather than inside `templates/plan.ts`, so it appears exactly once per plan prompt.
- New tests: `tests/core/token-quick-wins.test.ts` (fail-fast, Validate runs all, opt-out, no self-validation, every prompt terse) and *Diff focused on the task's files* in `tests/core/reviewer.test.ts`.
