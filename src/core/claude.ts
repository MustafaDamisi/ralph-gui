/**
 * The only module that spawns the `claude` CLI. Everything that starts a process takes an
 * injectable `spawn` so tests can use a scripted fake.
 */
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

/** `acceptEdits` for runs that edit files; `default` for read-only runs (in -p mode it denies anything not allowed). */
export type PermissionMode = 'acceptEdits' | 'default';

export interface ClaudeArgsOptions {
  allowedTools: readonly string[];
  model?: string;
  permissionMode?: PermissionMode;
  /**
   * Built-in tools to load (`--tools`): "" for none, or names such as "Read,Glob,Grep". Unset loads
   * Claude Code's default set. Every loaded tool's definition is sent (and paid for) on each call.
   */
  tools?: string;
  /** `--strict-mcp-config` with no config: none of the user's MCP servers (and their tool definitions) are loaded. */
  noMcp?: boolean;
  /** `--system-prompt`: replaces Claude Code's large default system prompt (only for small text-only tasks). */
  systemPrompt?: string;
}

/** Formats a USD amount without float noise (5 - 0.6 - 0.6 → "3.8"). */
export function formatUsd(value: number): string {
  return String(Math.max(0, Math.round(value * 10000) / 10000));
}

export function buildClaudeArgs(prompt: string, options: ClaudeArgsOptions, maxBudgetUsd: number): string[] {
  const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--permission-mode', options.permissionMode ?? 'acceptEdits'];
  if (options.allowedTools.length > 0) args.push('--allowedTools', ...options.allowedTools);
  if (options.tools !== undefined) args.push('--tools', options.tools);
  if (options.noMcp) args.push('--strict-mcp-config');
  if (options.systemPrompt !== undefined) args.push('--system-prompt', options.systemPrompt);
  if (options.model) args.push('--model', options.model);
  args.push('--max-budget-usd', formatUsd(maxBudgetUsd));
  return args;
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/** Token counts from a result line's `usage`; a field is present only when the CLI sent it. */
export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
}

const USAGE_FIELDS: ReadonlyArray<readonly [string, keyof TokenUsage]> = [
  ['input_tokens', 'inputTokens'],
  ['output_tokens', 'outputTokens'],
  ['cache_read_input_tokens', 'cacheReadInputTokens'],
  ['cache_creation_input_tokens', 'cacheCreationInputTokens'],
];

/** Reads the numeric `usage.*` fields; undefined when none arrived. Never writes a missing field as 0. */
export function parseUsage(usage: unknown): TokenUsage | undefined {
  if (typeof usage !== 'object' || usage === null || Array.isArray(usage)) return undefined;
  const u = usage as Record<string, unknown>;
  const out: TokenUsage = {};
  for (const [from, to] of USAGE_FIELDS) {
    const v = u[from];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[to] = v;
  }
  // The CLI reports all zeros when a call ends with an error (e.g. budget exceeded): that is "unknown", not 0.
  if (Object.values(out).every((v) => v === 0)) return undefined;
  return Object.keys(out).length > 0 ? out : undefined;
}

export type ClaudeEvent =
  | { type: 'log'; text: string; stream: 'stdout' | 'stderr' }
  | { type: 'result'; costUsd: number; isError: boolean; text?: string; usage?: TokenUsage };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function summarizeToolInput(input: unknown): string {
  if (!isRecord(input)) return '';
  for (const key of ['command', 'file_path', 'path', 'pattern', 'url', 'description']) {
    const v = input[key];
    if (typeof v === 'string' && v !== '') return v.length > 160 ? `${v.slice(0, 157)}...` : v;
  }
  return '';
}

/**
 * Parses one stdout line of `--output-format stream-json`. Never throws: lines that are not
 * JSON come back as raw log text, unknown event types are shown raw, and noisy ones are dropped.
 */
export function parseStreamLine(line: string): ClaudeEvent[] {
  const trimmed = line.trim();
  if (trimmed === '') return [];
  let msg: unknown;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return [{ type: 'log', text: line, stream: 'stdout' }];
  }
  if (!isRecord(msg)) return [{ type: 'log', text: line, stream: 'stdout' }];

  switch (msg.type) {
    case 'assistant': {
      const message = isRecord(msg.message) ? msg.message : {};
      const content = Array.isArray(message.content) ? message.content : [];
      const events: ClaudeEvent[] = [];
      for (const block of content) {
        if (!isRecord(block)) continue;
        if (block.type === 'text' && typeof block.text === 'string' && block.text !== '') {
          events.push({ type: 'log', text: block.text, stream: 'stdout' });
        } else if (block.type === 'tool_use' && typeof block.name === 'string') {
          const detail = summarizeToolInput(block.input);
          events.push({ type: 'log', text: `→ ${block.name}${detail ? ` ${detail}` : ''}`, stream: 'stdout' });
        }
      }
      return events;
    }
    case 'result': {
      const cost = typeof msg.total_cost_usd === 'number' && Number.isFinite(msg.total_cost_usd) ? msg.total_cost_usd : 0;
      const event: ClaudeEvent = { type: 'result', costUsd: cost, isError: msg.is_error === true };
      if (typeof msg.result === 'string') event.text = msg.result;
      const usage = parseUsage(msg.usage);
      if (usage) event.usage = usage;
      return [event];
    }
    case 'system': {
      if (msg.subtype === 'init') {
        const model = typeof msg.model === 'string' ? ` (model ${msg.model})` : '';
        return [{ type: 'log', text: `Claude session started${model}`, stream: 'stdout' }];
      }
      return [];
    }
    case 'user':
    case 'stream_event':
    case 'rate_limit_event':
      // Tool results and partial deltas: too noisy for the log panel.
      return [];
    default:
      return [{ type: 'log', text: line, stream: 'stdout' }];
  }
}

// ---------------------------------------------------------------------------
// Process handling
// ---------------------------------------------------------------------------

/** The subset of ChildProcess that the runner relies on; fakes implement just this. */
export interface ClaudeChild {
  pid?: number | undefined;
  stdout: Readable | null;
  stderr: Readable | null;
  stdin?: Writable | null;
  on(event: 'close', listener: (code: number | null) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
}

export type SpawnFn = (args: string[], options: { cwd: string }) => ClaudeChild;

export interface ClaudeResult {
  exitCode: number | null;
  costUsd: number;
  isError: boolean;
  /** The final `result` text of the stream, when Claude printed one. */
  text?: string;
  /** Token counts, when the result line had them. */
  usage?: TokenUsage;
}

export interface ClaudeHandle {
  child: ClaudeChild;
  pid: number | undefined;
  done: Promise<ClaudeResult>;
}

export interface RunClaudeOptions {
  args: string[];
  cwd: string;
  spawn?: SpawnFn;
  onEvent: (event: ClaudeEvent) => void;
}

/** Starts Claude and returns its handle right away; `done` settles when the process exits. */
export function startClaude({ args, cwd, spawn = defaultSpawn, onEvent }: RunClaudeOptions): ClaudeHandle {
  const child = spawn(args, { cwd });
  let costUsd = 0;
  let sawResultError = false;
  let resultText: string | undefined;
  let usage: TokenUsage | undefined;

  const done = new Promise<ClaudeResult>((resolve, reject) => {
    let exitCode: number | null = null;
    let exited = false;
    let pending = 0;
    let settled = false;

    const maybeFinish = (): void => {
      if (settled || !exited || pending > 0) return;
      settled = true;
      resolve({ exitCode, costUsd, isError: sawResultError || exitCode !== 0, ...(resultText !== undefined ? { text: resultText } : {}), ...(usage ? { usage } : {}) });
    };

    const pipe = (stream: Readable | null, kind: 'stdout' | 'stderr'): void => {
      if (!stream) return;
      pending += 1;
      const rl = createInterface({ input: stream, crlfDelay: Infinity });
      rl.on('line', (line) => {
        if (kind === 'stderr') {
          if (line.trim() !== '') onEvent({ type: 'log', text: line, stream: 'stderr' });
          return;
        }
        for (const ev of parseStreamLine(line)) {
          if (ev.type === 'result') {
            costUsd = ev.costUsd;
            sawResultError = ev.isError;
            if (ev.text !== undefined) resultText = ev.text;
            if (ev.usage) usage = ev.usage;
          }
          onEvent(ev);
        }
      });
      rl.on('close', () => {
        pending -= 1;
        maybeFinish();
      });
    };

    pipe(child.stdout, 'stdout');
    pipe(child.stderr, 'stderr');

    child.on('error', (err: Error) => {
      if (settled) return;
      settled = true;
      const hint = (err as NodeJS.ErrnoException).code === 'ENOENT' ? ' (is the Claude Code CLI installed and on PATH?)' : '';
      reject(new Error(`Failed to start claude: ${err.message}${hint}`));
    });
    child.on('close', (code: number | null) => {
      exitCode = code;
      exited = true;
      maybeFinish();
    });
  });

  return { child, pid: child.pid, done };
}

export function runClaude(options: RunClaudeOptions): Promise<ClaudeResult> {
  return startClaude(options).done;
}

// ---------------------------------------------------------------------------
// Locating the CLI (Windows needs care: npm installs a .cmd shim, and Node refuses to
// spawn .cmd files without a shell, which cannot carry multi-line prompts safely).
// ---------------------------------------------------------------------------

export interface ClaudeLaunch {
  command: string;
  prefixArgs: string[];
  shell: boolean;
  /** When true the prompt is written to stdin instead of passed as an argument. */
  promptViaStdin: boolean;
}

interface FsLike {
  existsSync(p: string): boolean;
  readFileSync(p: string, encoding: 'utf8'): string;
}

/** Finds the JS entry point inside an npm `.cmd` shim, e.g. `"%dp0%\node_modules\...\cli.js"`. */
export function scriptFromCmdShim(shimText: string, shimDir: string): string | undefined {
  const m = /"%~?dp0%?\\?([^"%]+\.(?:c|m)?js)"/i.exec(shimText);
  if (!m?.[1]) return undefined;
  return path.win32.join(shimDir, m[1]);
}

export function resolveClaudeLaunch(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  fs: FsLike = { existsSync, readFileSync },
  nodePath: string = process.execPath,
): ClaudeLaunch {
  const plain: ClaudeLaunch = { command: 'claude', prefixArgs: [], shell: false, promptViaStdin: false };
  if (platform !== 'win32') return plain;

  const pathVar = env.PATH ?? env.Path ?? '';
  const exts = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  for (const dir of pathVar.split(';').filter(Boolean)) {
    for (const ext of exts) {
      const candidate = path.win32.join(dir, `claude${ext.toLowerCase()}`);
      if (!fs.existsSync(candidate)) continue;
      const lower = ext.toLowerCase();
      if (lower === '.exe' || lower === '.com') {
        return { command: candidate, prefixArgs: [], shell: false, promptViaStdin: false };
      }
      if (lower === '.cmd' || lower === '.bat') {
        try {
          const script = scriptFromCmdShim(fs.readFileSync(candidate, 'utf8'), dir);
          if (script && fs.existsSync(script)) {
            return { command: nodePath, prefixArgs: [script], shell: false, promptViaStdin: false };
          }
        } catch {
          // fall through to the shell launch
        }
        return { command: candidate, prefixArgs: [], shell: true, promptViaStdin: true };
      }
    }
  }
  return plain;
}

/** Quotes one argument for cmd.exe (only used for the shell fallback, which never carries the prompt). */
export function quoteForCmd(arg: string): string {
  return `"${arg.replace(/"/g, '""')}"`;
}

/** Turns built args into what actually gets spawned for a given launch. */
export function argsForLaunch(launch: ClaudeLaunch, args: string[]): { argv: string[]; stdinText?: string } {
  let argv = [...args];
  let stdinText: string | undefined;
  if (launch.promptViaStdin && argv[0] === '-p' && argv.length > 1) {
    stdinText = argv[1];
    argv = ['-p', ...argv.slice(2)];
  }
  argv = [...launch.prefixArgs, ...argv];
  if (launch.shell) argv = argv.map(quoteForCmd);
  return stdinText === undefined ? { argv } : { argv, stdinText };
}

let cachedLaunch: ClaudeLaunch | undefined;

export const defaultSpawn: SpawnFn = (args, { cwd }) => {
  cachedLaunch ??= resolveClaudeLaunch();
  const launch = cachedLaunch;
  const { argv, stdinText } = argsForLaunch(launch, args);
  const child = nodeSpawn(launch.shell ? quoteForCmd(launch.command) : launch.command, argv, {
    cwd,
    shell: launch.shell,
    // POSIX: own process group so stop() can kill the whole tree with kill(-pid).
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: [stdinText === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
  });
  if (stdinText !== undefined && child.stdin) {
    child.stdin.end(stdinText);
  }
  return child;
};

/** Checks that the CLI can be run at all; returns its version line or throws a clear error. */
export function checkClaudeAvailable(): string {
  const launch = resolveClaudeLaunch();
  const { argv } = argsForLaunch(launch, ['--version']);
  const res = spawnSync(launch.shell ? quoteForCmd(launch.command) : launch.command, argv, {
    shell: launch.shell,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
  });
  if (res.error || res.status !== 0) {
    const reason = res.error ? res.error.message : (res.stderr || `exit code ${res.status}`).trim();
    throw new Error(
      `Could not run "claude --version" (${reason}). Install Claude Code (https://claude.com/claude-code) and make sure "claude" is on your PATH.`,
    );
  }
  return res.stdout.trim();
}

// ---------------------------------------------------------------------------
// Killing
// ---------------------------------------------------------------------------

export type KillCommand =
  | { kind: 'exec'; command: 'taskkill'; args: string[] }
  | { kind: 'group'; pid: number };

/** Tree-kill semantics: `taskkill /T /F` on Windows, signal the process group elsewhere. */
export function killCommand(pid: number, platform: NodeJS.Platform = process.platform): KillCommand {
  if (platform === 'win32') return { kind: 'exec', command: 'taskkill', args: ['/PID', String(pid), '/T', '/F'] };
  return { kind: 'group', pid };
}

export function killProcessTree(pid: number | undefined, platform: NodeJS.Platform = process.platform): void {
  if (pid === undefined) return;
  const cmd = killCommand(pid, platform);
  if (cmd.kind === 'exec') {
    spawnSync(cmd.command, cmd.args, { windowsHide: true, stdio: 'ignore' });
    return;
  }
  try {
    process.kill(-cmd.pid, 'SIGTERM');
  } catch {
    try {
      process.kill(cmd.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
}

/** Default `kill` dependency for the runner. */
export function killClaude(child: ClaudeChild): void {
  killProcessTree(child.pid);
}
