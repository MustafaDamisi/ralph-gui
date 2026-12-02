# Tasks: add-built-in-terminal

Do these in order. Tick a box only when its test plan passes and `npm run typecheck && npm test && npm run lint && npm run build` stay green. Tests never start a real shell or PTY (all through an injected factory) and never use the network.

## 1. Dependencies
- [x] 1.1 Add the PTY and xterm packages
  - **Implementation:**
    - Add `@lydell/node-pty` under `optionalDependencies`, plus `@xterm/xterm` and `@xterm/addon-fit` as dev dependencies (bundled into the web build).
    - Load the PTY lazily with `await import(...)` in a try/catch, so a missing module never breaks startup.
    - Check that `npm install` succeeds on Windows with Node 24 without build tools; if the prebuilt package fails, record that here and fall back to `node-pty`.
  - **Test plan:** `npm install`, then the full gate exits 0, plus a smoke script in the scratchpad (not in tests) that spawns one real PTY, writes `echo ok`, sees `ok` and exits.
  - **Findings (2026-12-02):** `@lydell/node-pty@1.2.0-beta.18` installs prebuilt on Windows / Node 24 (no build tools). A real `powershell.exe` PTY echoed `ralph-smoke-ok`. node-pty's own `kill()` left the Node process unable to exit, while `taskkill /PID <pid> /T /F` let it exit cleanly, so `close()`/`closeAll()` must tree-kill (as specified).

## 2. Core
- [x] 2.1 `src/core/terminal.ts`
  - **Implementation:** a `TerminalManager({ loadPty, killTree, platform, env })` with `create(root, cols, rows)`, `list()`, `subscribe(id, from, fn)`, `write`, `resize`, `close`, `closeAll()`, plus `TerminalUnavailableError` and the `terminal` config key. The output ring buffer is sized by bytes (UTF-8 length) and trims from the front.
  - **Test plan:** `tests/core/terminal.test.ts` covers *Create in the workspace root*, *Limit*, *Module missing*, *Replay after reconnect*, *Replay is capped* and *Close kills the tree*; `tests/core/config.test.ts` covers the `terminal` key.

## 3. Server
- [x] 3.1 Session token and terminal endpoints
  - **Implementation:**
    - `createApp` generates the token with `crypto.randomBytes(32)` and exposes `GET /api/session`. A token middleware on `/api/terminals*` compares with `crypto.timingSafeEqual`.
    - Endpoints as in the api spec; the stream reuses the SSE pattern from `sse.ts`.
    - `createApp` accepts a `terminals` option (an injectable manager).
    - `src/cli.ts` calls `closeAll()` on shutdown and on `process.on('exit')`.
  - **Test plan:** `tests/server/terminal-api.test.ts` covers *Token required*, *Token changes per start*, *Round trip*, *Unavailable* and *Disabled per repo* (403).

## 4. UI
- [x] 4.1 Terminal screen
  - **Implementation:**
    - `TerminalScreen.tsx` with session sub-tabs. A `TerminalView` is created by an injectable factory (default: xterm + fit addon, `onData` → input, `ResizeObserver` → fit + resize).
    - Add the 9th sidebar tab "Terminal".
    - The API client sends `X-Ralph-Token` and fetches the token once.
  - **Test plan:** `tests/ui/terminal.test.tsx` covers *New terminal sends the token* and *Unavailable message* with a fake view factory; update *Tabs shown* in `tests/ui/app.test.tsx` to 9 tabs.

## 5. Docs and final check
- [x] 5.1 README and full gate
  - **Implementation:** README section "Terminal": what it is, the token, `terminal: false`, and what to do when the module is unavailable.
  - **Test plan:** the full gate exits 0, and every scenario in this change maps to a passing test.

## 6. Manual (non-gating)
- [ ] 6.1 Use the terminal for real
  - **Implementation:** open two terminals and run `git status`, `npm test` and an interactive program (`node` REPL); reload the page; close a terminal.
  - **Test plan:** checklist: colors and cursor work; the reload reattaches with history; closing leaves no `powershell.exe` behind in Task Manager; with `terminal: false` the tab shows the message. Record findings here.
  - **Partial findings (2026-12-02, API only, no browser):** against the built server with a real PowerShell, requests without the token get 401, create returns 201, input `echo e2e-$((6*7))` streams back `e2e-42`, and delete kills the shell (pid verified gone). This found and fixed a bug: on Windows node-pty reports pid 0 at creation, so the manager now reads the pid live (regression test in `tests/core/terminal.test.ts`). Still to check by hand: the browser view, colors, reload/reattach, interactive programs.
  - **Status at archive (2026-12-02):** not done (allowed at archive).
