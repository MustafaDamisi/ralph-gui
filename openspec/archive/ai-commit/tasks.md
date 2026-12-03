# Tasks: ai-commit

Start after `token-quick-wins` is archived (this change builds on its Reviewer invocation text). Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Tests never spawn the real `claude` and never use the network. Git tests use real git in temp repos.

## 1. Permission mode
- [x] 1.1 `permissionMode` in `buildClaudeArgs`; reviewer and commit runs read-only
  - **Implementation:** `buildClaudeArgs(prompt, { allowedTools, model, permissionMode = 'acceptEdits' }, budget)`; `buildReviewerArgs` passes `'default'`. The existing exact-args test is unchanged.
  - **Files:** src/core/claude.ts, src/core/reviewer.ts, tests/core/claude.test.ts, tests/core/reviewer.test.ts
  - **Test plan:** *Args built from config*, *Never bypasses permissions*, *Read-only mode* and *Read-only reviewer*.

## 2. Git
- [x] 2.1 `dirtyFiles`, `buildCommitDiff`, `commitSelected`
  - **Implementation:**
    - `dirtyFiles()` parses `status --porcelain -z` status letters.
    - `commitSelected` runs `add --` and then `commit -m subject [-m body]` (never `--no-verify`), with the fallback identity only when none is set.
    - `buildCommitDiff(root, files)` lives in a new `src/core/commit.ts`: it reuses `isSuspicious` from `git-setup.ts`, lists lockfiles and binaries (a NUL byte in the first 8 KB) in the stat only, and builds untracked "new file" sections from disk.
  - **Files:** src/core/git.ts, src/core/commit.ts, tests/core/git-commit.test.ts
  - **After:** 1.1
  - **Test plan:** `tests/core/git-commit.test.ts`: *Statuses parsed*, *Secrets and lockfiles stay out*, *Truncated*, *Only selected files, hooks run* and *Hook failure* (a real `.git/hooks/pre-commit` script; on Windows, git runs it through its bundled sh).

## 3. Commit message run
- [x] 3.1 `CommitMessageRun`, `buildCommitMessagePrompt`, `commitModel`
  - **Implementation:**
    - `CommitMessageRun extends BaseRun` in `runs.ts`: `kind: "commit-message"`, one call with no tools and permission `default`, a 0.10 budget, the model resolved picker → `config.commitModel` → undefined, and result text through `parseCommitMessage` (strips fences).
    - Add `commitModel` to config, and `'commit-message'` to `RunKind` (History shows it).
  - **Files:** src/core/runs.ts, src/core/prompts.ts, src/core/config.ts, src/core/events.ts, tests/core/commit-prompt.test.ts, tests/core/config.test.ts
  - **After:** 2.1
  - **Test plan:** `tests/core/commit-prompt.test.ts`: *One cheap call, no tools*, *Fences stripped* and the empty-diff refusal; `tests/core/config.test.ts`: *Optional, validated*.

## 4. Server
- [x] 4.1 `/api/git/status`, `/api/git/commit/preview`, `/api/git/commit`
  - **Implementation:** the endpoints from the api spec. Preview launches the run through `launch()` (so the one-active-run rule applies) and awaits its result with a 60 s timeout. Commit validates the selection against `dirtyFiles()` before calling `commitSelected`.
  - **Files:** src/server/app.ts, tests/server/commit-api.test.ts
  - **After:** 3.1
  - **Test plan:** `tests/server/commit-api.test.ts`: *Preview then commit an edited message*, *Refusals* and *Secrets never reach Claude*.

## 5. UI
- [x] 5.1 Commit dialog
  - **Implementation:** `CommitDialog.tsx` (following `ArchiveDialog.tsx`), opened from Overview's Repository card, plus api methods `getGitStatus`, `previewCommitMessage` and `commitFiles`. The model control reuses `ModelPicker` with its own storage key `ralph.model.commit.<root>`.
  - **Files:** web/src/components/CommitDialog.tsx, web/src/screens/OverviewScreen.tsx, web/src/api.ts, web/src/styles.css, tests/ui/commit-dialog.test.tsx
  - **After:** 4.1
  - **Test plan:** `tests/ui/commit-dialog.test.tsx`: *Edit and commit selected files* and *Hidden when clean, Cancel commits nothing*.

## 6. Docs and final check
- [x] 6.1 README and full gate
  - **Implementation:** README section "Commit with AI": the two steps, what is never sent to Claude, that hooks run, how the model is chosen, the cost, and the endpoints.
  - **Files:** README.md
  - **Test plan:** the full gate exits 0, and every scenario in this change maps to a passing test.

## 7. Manual (non-gating)
- [ ] 7.1 Real CLI checks
  - **Implementation:**
    - With the real `claude`, run a reviewer in `--permission-mode default` on a scratch repo: it must still read files and return a verdict.
    - Run Commit with AI on a repo with a dirty `.env`: it must stay unchecked and not appear in the prompt (check the run log).
  - **Files:** openspec/changes/ai-commit/tasks.md
  - **Test plan:** checklist recorded here: reviewer verdict parsed (not inconclusive); the commit message is sensible; hooks ran; the cost shows in History.
  - **Status at archive (2026-12-03):** not done (allowed at archive).
