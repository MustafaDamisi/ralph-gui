# Proposal: add-reviewer-agent

Second of four planned changes (`add-quick-actions` → **`add-reviewer-agent`** → `add-built-in-terminal` → `add-parallel-agents`). Implement after `add-quick-actions` is archived; it uses that change's per-run model.

## Why
Validators prove the code builds and the tests pass. They don't prove the task did what the spec asked: Claude can satisfy weak tests, skip a scenario, or change unrelated code. Today only the human in the Review tab catches that, after the fact. A second agent can catch it inside the loop, while it's cheap to fix.

## What
An optional **reviewer agent**: a second Claude run with read-only tools (`Read`, `Glob`, `Grep`), started after a task's validators pass and before its commit. It gets the task, the change's spec paths and the task's diff, and must answer with a JSON verdict: `approve` or `changes_requested`, plus findings with severity, file and message.

- `reviewer: "off"` (default): no change in behavior.
- `reviewer: "advisory"`: the verdict and findings are logged and stored with the task in the review session, but never block.
- `reviewer: "blocking"`: `changes_requested` with at least one `high` or `medium` finding counts like a failed validator. Loop mode retries with the findings in the prompt; single-pass marks the task `failed`. Low-only findings never block.
- An unparseable answer is `inconclusive`, which never blocks (a broken reviewer must not stall the loop), and is logged as a warning.
- The reviewer's cost counts toward the run budget, and `reviewerModel` (or the run's model) chooses its model.
- The reviewer needs a diff, so it runs only in branch isolation; otherwise it's skipped with a warning.

## Scope
- `src/core/reviewer.ts`: prompt, args and verdict parsing.
- Runner integration with a `review_result` event; `ClaudeResult` gains the final result `text`.
- Config keys `reviewer` and `reviewerModel`.
- UI: reviewer settings, verdict lines in the run log, and findings in the Review tab.

## Non-goals
- Reviewing plan runs or the whole change at the end. This is per task.
- Letting the reviewer edit files or run commands.
- Several reviewers, voting, or a reviewer-to-implementer conversation beyond the retry prompt.
- Reviewing in `isolation: "none"` (there's no reliable diff).

## Risks
- **Cost roughly doubles per attempt.** Mitigation: off by default; it counts toward `runBudgetUsd`; `reviewerModel` can be a cheaper model.
- **Nitpicking reviewers block progress.** Mitigation: only `high`/`medium` findings block; the prompt tells the reviewer to judge against the task and spec scenarios only; attempts are still capped by `maxAttemptsPerTask`.
- **Prompt-injected diffs.** The diff is untrusted text inside the prompt. Mitigation: the reviewer has read-only tools and its only output that matters is the parsed verdict, so the worst case is a wrong verdict, which a human still reviews.
- **Huge diffs.** Mitigation: the diff is truncated to 60,000 characters, with a note telling the reviewer to read the files it needs.
