# runner (delta for ai-commit)

## MODIFIED Requirements

### Requirement: Claude invocation
The system MUST build the Claude CLI arguments as: `-p <prompt> --output-format stream-json --verbose --permission-mode <mode> --allowedTools <each configured tool>`, plus `--model <model>` when configured and `--max-budget-usd <remaining run budget>` always. **`<mode>` SHALL be `acceptEdits` for runs that edit files (implement, plan, conflict resolution) and `default` for read-only runs (reviewer, commit message). `--allowedTools` SHALL be omitted when the list is empty.** The process SHALL run with `cwd` set to the workspace root. Only `src/core/claude.ts` MAY spawn the process, and it SHALL accept an injected spawn function.

#### Scenario: Args built from config
- **GIVEN** config with `allowedTools: ["Read","Edit"]`, `model: "sonnet"` and a remaining budget of 3.5
- **WHEN** the args are built for prompt "P"
- **THEN** they equal `["-p","P","--output-format","stream-json","--verbose","--permission-mode","acceptEdits","--allowedTools","Read","Edit","--model","sonnet","--max-budget-usd","3.5"]`

#### Scenario: Never bypasses permissions
- **WHEN** args are built for any valid config **and either permission mode**
- **THEN** they never contain "bypassPermissions" or "--dangerously-skip-permissions"

#### Scenario: Read-only mode
- **WHEN** args are built with `permissionMode: "default"` and no tools
- **THEN** they contain `--permission-mode default` and no `--allowedTools`
