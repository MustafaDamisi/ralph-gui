# Proposal: add-built-in-terminal

Third of four planned changes (`add-quick-actions` → `add-reviewer-agent` → **`add-built-in-terminal`** → `add-parallel-agents`). It doesn't depend on the reviewer; it does build on `add-quick-actions`' "Open in…" (both stay: the built-in terminal is for quick commands, Open in… for real work).

## Why
Small jobs still force a context switch: running a script, checking `git log`, installing a package, poking at a failing test. A terminal tab inside Ralph GUI keeps those in the same window, next to the run output.

## What
- A **Terminal** tab (9th in the sidebar) with up to 4 shell sessions, rendered with xterm.js. Each session is a real PTY (`@lydell/node-pty`, a prebuilt build of node-pty, as an optional dependency), started in the workspace root: PowerShell on Windows, `$SHELL` (or `/bin/bash`) elsewhere.
- Output streams over SSE with a 256 KB replay buffer, so a page reload reconnects to the same sessions. Input, resize and close go through POST/DELETE.
- Closing a session (or quitting the server) kills its whole process tree.
- If the PTY module can't load, the tab says so and how to fix it. Nothing else breaks, and there is no half-working pipe fallback.
- `terminal: false` in `.ralph/config.json` turns the feature off for a repo.

## Security
A terminal means arbitrary command execution, so on top of the existing guards (127.0.0.1 only, Host and Origin checks):
- Every terminal request needs a **per-server-start token**: a random 32-byte hex string from `GET /api/session`. Mutations send it in an `X-Ralph-Token` header, which forces a CORS preflight that other sites can't pass. The stream (where EventSource can't set headers) takes it as `?token=`. Same-origin pages can read `/api/session`; other sites can't (no CORS headers).
- Sessions never start without a token match, and the token is compared in constant time.

## Scope
- `src/core/terminal.ts`: session manager with an injectable PTY factory.
- `src/server/`: session token and terminal endpoints.
- `web/`: Terminal screen using `@xterm/xterm` + `@xterm/addon-fit`, behind an injectable view so jsdom tests don't need a canvas.

## Non-goals
- Remote access, sharing a session with others, or recording sessions to disk.
- A pipe-based fallback without a PTY (interactive programs would misbehave).
- Shell selection beyond the platform default, profiles, themes or split panes.
- Running Ralph runs inside the terminal (runs keep their own output panel).

## Risks
- **Native module install failures** (node-pty needs a compiler without prebuilds). Mitigation: a prebuilt fork as an *optional* dependency; a load failure makes only the terminal unavailable (503 + message).
- **Command execution from the browser.** Mitigation: the token above plus the existing guards; the feature can be disabled per repo; sessions are capped at 4.
- **Orphaned shells.** Mitigation: tree-kill on close and on server shutdown (`SIGINT`/`SIGTERM`/exit hooks), reusing `killProcessTree`.
- **Memory from chatty output.** Mitigation: the replay buffer is capped at 256 KB per session and SSE delivery is ordered with ids.
