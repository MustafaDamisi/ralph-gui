# launch Specification

## Purpose
Opening the workspace in the user's own terminal, editor or file manager without ever putting the path in a command line.

_Introduced by change `add-quick-actions` (archived 2026-12-02)._

## Requirements

### Requirement: Launch commands
`launchCommand(target, { platform, editor, hasWindowsTerminal })` MUST return `{ command, args, shell }` for `target` `terminal`, `editor` or `folder`, to be spawned with `cwd` set to the workspace root, detached and without inherited stdio. The repo path SHALL NOT appear in `command` or `args`; it is only the `cwd`.

| target | win32 | darwin | other |
|---|---|---|---|
| terminal | `wt.exe -d .` if Windows Terminal is installed, else `cmd.exe /c start "" cmd.exe` | `open -a Terminal .` | `x-terminal-emulator` |
| editor | `cmd.exe /c <editor> .` | `<editor> .` | `<editor> .` |
| folder | `explorer.exe .` | `open .` | `xdg-open .` |

`editor` SHALL default to `code` and MUST match `^[A-Za-z0-9._-]+$`; anything else is rejected.

#### Scenario: Windows terminal choice
- **WHEN** `launchCommand("terminal", { platform: "win32", hasWindowsTerminal: true })` and the same with `false` are built
- **THEN** they are `wt.exe ["-d","."]` and `cmd.exe ["/c","start","\"\"","cmd.exe"]`

#### Scenario: Editor and folder
- **WHEN** commands are built for `editor` with `editor: "cursor"` on darwin, and for `folder` on linux
- **THEN** they are `cursor ["."]` and `xdg-open ["."]`

#### Scenario: Unsafe editor refused
- **WHEN** `launchCommand("editor", { platform: "linux", editor: "code; rm -rf ~" })` is built
- **THEN** it throws an error mentioning "editor"

### Requirement: Editor setting
The config MUST accept an optional `editor` key (string matching `^[A-Za-z0-9._-]+$`, default `code`). Any other value SHALL be rejected with an error mentioning `editor`.

#### Scenario: Bad editor in config
- **GIVEN** `.ralph/config.json` is `{"editor": "code && calc"}`
- **WHEN** config is loaded
- **THEN** it throws an error mentioning "editor"
