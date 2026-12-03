# Proposal: token-context-pruning

Source: `ralph-gui-improvement-notes.md` Section 6.3 #7, #9, #10 and 6.4 #11–14, plus the 6.5 proof. 6.3 #8 (model routing) is implemented in `model-preferences`, following 10.1. Last in `openspec/roadmap.md`: it needs `history-cost` to measure and `model-preferences` to route.

## Why
After `token-quick-wins`, the remaining waste (notes 6.1) is context:
- every attempt re-reads the proposal and **all** spec deltas, plus the full `tasks.md`;
- identical failures repeat until the attempt cap;
- the reviewer runs even on trivial diffs;
- Claude spends tool calls finding small files it could have been shown;
- parallel agents each re-read the same specs.

## What
1. **Relevant specs only (#7):** `relevantContextPaths(root, change, task)` includes a spec delta when its text mentions one of the task's `Files:` paths, or its requirement names share a significant word (≥ 4 letters, not a stop word) with the task title. The prompt gets only the task's own `tasks.md` block instead of the full file path "for context". If nothing matches, the proposal plus all specs are sent (today's behavior) with a log warning; never zero context.
2. **Stop on repeated failure (#9):** a failure signature = the failing validator ids plus the first 200 characters of each output, normalized (timestamps, durations, absolute paths and hex ids stripped). The same signature on two consecutive attempts ends the task `blocked` with "Same failure twice — stopping, needs a human note or a different approach." Conflict-resolution attempts don't count.
3. **Reviewer only when it matters (#10):** `reviewerWhen: "always" | "non-trivial"`, **default `"always"`** (no silent behavior change). `non-trivial` skips the review when the diff is under 50 changed lines and touches no test file, or the title says docs/chore. Skips emit `review_result` with verdict `skipped` and the Review tab shows "Reviewer skipped (trivial change)".
4. **Inline small files (#11):** when a task's `Files:` has ≤ 3 existing files, each < 200 lines and ≤ 10,000 characters in total, their contents go into the prompt (a fenced block per file, labeled with its path) instead of asking Claude to read them.
5. **Scoped shell per task (#12), opt-in:** `restrictToolsPerTask` (default `false`). When on and the task has `Files:` hints, `Bash(...)` entries are limited to the language's test runner on those paths (e.g. `Bash(npx vitest <file>)`, `Bash(python -m pytest <file>)`). The read/edit tools are unchanged. It's off by default because a wrong restriction would block legitimate work.
6. **Caching / session reuse (#13): investigate only.** Check what the installed Claude Code CLI supports for reusing context across `-p` calls (`--continue`, `--resume`, session ids, prompt caching visible as `cache_read_input_tokens`), record the findings here, and implement only what works without a new dependency. Otherwise close the item as "investigated, not available". No custom cache layer.
7. **Shared spec summary for parallel agents (#14), after #1 works:** with `agents > 1`, the runner builds the relevant-spec list once per run and passes the same short spec digest (requirement names plus scenario names per relevant domain) into each agent's prompt in place of the instruction to read every spec. The full files stay available to `Read`.

## Proof (notes 6.5)
Same 3 tasks as `token-quick-wins` (task 1.1 there), measured with History's per-task costs and tokens before and after each item. Definition of done: total cost at least 30% below the `token-quick-wins` "after" numbers with no rise in `blocked`/`failed`. An item that lowers cost but raises failures is reverted, with a note.

## Non-goals
No other AI providers, local models or fine-tuning; no change to the $5 budget default; never removing the reviewer.

## Risks
- **Relevance matching misses a needed spec** and quality drops. Mitigation: the fallback to all specs, the full files always remain readable, and the measurement gate.
- **The repeat detector stops a task that would have passed.** Mitigation: it only fires on identical normalized signatures twice in a row; the message points to a human note.
- **Inlined files go stale between attempts.** Re-built on each attempt from disk.
