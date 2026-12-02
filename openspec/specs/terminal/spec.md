# terminal Specification

## Purpose
Built-in, token-protected shell sessions (real PTYs) in the workspace root, with replay on reconnect and tree-kill on close.

_Introduced by change `add-built-in-terminal` (archived 2026-12-02)._

## Requirements

### Requirement: Terminal sessions
A `TerminalManager` MUST create sessions through an injected PTY factory `(shell, args, { cwd, cols, rows, env }) → pty`, where `pty` has `pid`, `onData`, `onExit`, `write`, `resize` and `kill`. The shell is `powershell.exe -NoLogo` on win32, and `$SHELL` (else `/bin/bash`) with no arguments elsewhere. Each session has an `id`, the `cwd` (the workspace root at creation), and `cols`/`rows` clamped to 20–500 and 5–200. At most 4 sessions may be open; creating a fifth SHALL fail with an error mentioning "4". When the PTY module cannot be loaded, creation SHALL fail with a `TerminalUnavailableError` whose message says how to install it.

#### Scenario: Create in the workspace root
- **GIVEN** a fake PTY factory and platform `win32`
- **WHEN** a session is created for root `C:\repo` with 100×30
- **THEN** the factory received `powershell.exe`, `["-NoLogo"]`, cwd `C:\repo`, cols 100 and rows 30

#### Scenario: Limit
- **GIVEN** 4 open sessions
- **WHEN** a fifth is created
- **THEN** it throws an error mentioning "4"

#### Scenario: Module missing
- **GIVEN** a PTY loader that throws
- **WHEN** a session is created
- **THEN** it throws `TerminalUnavailableError`

### Requirement: Session I/O
Each session MUST keep its output in order with increasing sequence numbers, holding at most the last 256 KB for replay. Subscribers SHALL get the replay from a given sequence and then live data. `write` SHALL forward input unchanged, and `resize` SHALL clamp and forward. When the shell exits, subscribers SHALL get an `exit` event with the exit code, and the session is removed. `close(id)` SHALL kill the process tree via `killProcessTree(pid)` and remove the session. `closeAll()` SHALL close every session and SHALL be called on server shutdown.

#### Scenario: Replay after reconnect
- **GIVEN** a session whose fake PTY emitted "a", "b", "c"
- **WHEN** a subscriber attaches from sequence 1
- **THEN** it receives "b" and "c", then live data

#### Scenario: Replay is capped
- **WHEN** a fake PTY emits 300 KB of output
- **THEN** the replay from sequence 0 totals at most 256 KB and ends with the most recent bytes

#### Scenario: Close kills the tree
- **GIVEN** an injected tree-kill spy
- **WHEN** a session with pid 4242 is closed
- **THEN** the spy received 4242 and the session is gone

### Requirement: Terminal setting
The config MUST accept an optional boolean `terminal` (default `true`). When it is `false`, terminal endpoints SHALL answer 403 with a message mentioning `.ralph/config.json`.

#### Scenario: Disabled per repo
- **GIVEN** `.ralph/config.json` is `{"terminal": false}`
- **WHEN** a session is requested
- **THEN** the status is 403
