# Proposal: add-quick-actions

First of four planned changes (`add-quick-actions` → `add-reviewer-agent` → `add-built-in-terminal` → `add-parallel-agents`). Each one is implemented, validated and archived on its own.

## Why
Three small gaps make people leave the app or hit a wall:
1. **No git, no undo.** Review and undo need a git repo with at least one commit. A fresh folder gets "no commits yet" or the "No undo" warning, and the user has to go to a terminal to fix it.
2. **One model for everything.** `model` is a per-repo setting, but the right model depends on the run: a strong one for planning or a hard task, a cheap one for routine tasks. Changing Settings before every run is clumsy, and History doesn't show which model a run used.
3. **Jumping to your own tools.** Opening the repo in your terminal or editor means finding the folder by hand.

## What
1. **Initialize git** (Overview, when the folder is not a repo or has no commits), in two steps, so nothing is committed blind:
   - **Initialize:** `git init -b main` and a `.gitignore` that includes `node_modules/`, `.ralph/runs/`, `.ralph/reviews/` and `.env*` (lines are appended only if missing; an existing file is never rewritten).
   - **First commit:** shows exactly which files will be committed, flags likely secrets (`.env*`, `*.pem`, `*.key`, `id_rsa*`, `*credentials*.json`) and requires an explicit "I checked these" before committing. Asks for an author name/email (saved to the repo's local git config) if git has none, instead of using the Ralph fallback identity for the user's own first commit.
2. **Model picker per run** on Plan, Implement and Retry with note: "Default", Opus, Sonnet, Haiku or Custom. It overrides `config.model` for that run only and is remembered per repo in the browser. The model is recorded in `run_started` and shown in History.
3. **Open in…** buttons (header): Terminal, Editor and Folder, launching the user's own apps in the repo root. Commands per platform are fixed (no user text in a shell). The editor command comes from the new config key `editor` (default `code`), restricted to a plain command name.

## Scope
- Core: `src/core/git-setup.ts` (init, gitignore, preview, first commit), `src/core/launch.ts` (launch commands), `model` in run options/events/history, `editor` config key.
- Server: `POST /api/git/init`, `GET /api/git/initial-commit/preview`, `POST /api/git/initial-commit`, `POST /api/open`, and an optional `model` on run-starting endpoints.
- UI: git setup card on Overview, model picker component, Open in… menu.

## Non-goals
- Cloning, remotes, push/pull, branches other than `main` at init.
- Model-specific settings such as effort or thinking budget, or validating that a model id exists (Claude Code reports unknown models itself).
- A built-in terminal (that's `add-built-in-terminal`).
- Choosing which terminal app to open (we use the platform default; Windows Terminal is preferred when installed).

## Risks
- **Committing secrets in the first commit.** Mitigation: the preview flags them, the commit requires explicit confirmation when any are flagged, and `.env*` is added to `.gitignore` before the preview.
- **Command injection through launchers.** Mitigation: fixed argv per platform, the repo path is passed as the `cwd` (never in a command string), and `editor` must match `^[A-Za-z0-9._-]+$`.
- **Wrong authorship.** Mitigation: the first commit refuses to use the fallback identity; the user provides name/email or configures git.
- **Model ids changing over time.** Mitigation: presets use Claude Code's aliases (`opus`, `sonnet`, `haiku`), and Custom accepts any id matching `^[A-Za-z0-9._:\[\]-]+$`.
