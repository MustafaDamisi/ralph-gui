import { describe, expect, it } from 'vitest';
import {
  argsForLaunch,
  buildClaudeArgs,
  killCommand,
  parseStreamLine,
  resolveClaudeLaunch,
  runClaude,
  scriptFromCmdShim,
  type ClaudeEvent,
} from '../../src/core/claude.js';
import { DEFAULT_CONFIG } from '../../src/core/config.js';
import { buildPlanArgs } from '../../src/core/runs.js';
import { assistantLine, fakeSpawn, resultLine } from '../fakes/fake-claude.js';

describe('Claude invocation', () => {
  it('Args built from config', () => {
    expect(buildClaudeArgs('P', { allowedTools: ['Read', 'Edit'], model: 'sonnet' }, 3.5)).toEqual([
      '-p',
      'P',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'acceptEdits',
      '--allowedTools',
      'Read',
      'Edit',
      '--model',
      'sonnet',
      '--max-budget-usd',
      '3.5',
    ]);
  });

  it('omits --model when unset and formats the budget without float noise', () => {
    const args = buildClaudeArgs('P', { allowedTools: ['Read'] }, 5 - 0.6 - 0.6);
    expect(args).not.toContain('--model');
    expect(args.slice(-2)).toEqual(['--max-budget-usd', '3.8']);
  });

  it('Read-only mode', () => {
    const args = buildClaudeArgs('P', { allowedTools: [], permissionMode: 'default' }, 0.1);
    expect(args.join(' ')).toContain('--permission-mode default');
    expect(args).not.toContain('--allowedTools');
    expect(args).not.toContain('acceptEdits');
  });

  it('Never bypasses permissions', () => {
    const configs = [
      { allowedTools: DEFAULT_CONFIG.allowedTools },
      { allowedTools: [] as string[], model: 'opus' },
      { allowedTools: ['Read', 'Bash(npm run *)'], model: 'sonnet' },
      { allowedTools: ['Read'], permissionMode: 'default' as const },
      { allowedTools: [] as string[], permissionMode: 'acceptEdits' as const },
    ];
    for (const c of configs) {
      const args = buildClaudeArgs('do things', c, 1);
      expect(args).not.toContain('bypassPermissions');
      expect(args).not.toContain('--dangerously-skip-permissions');
      expect(args.join(' ')).not.toMatch(/bypassPermissions|dangerously/);
    }
  });

  it('Plan has no shell', () => {
    const args = buildPlanArgs('plan it', { ...DEFAULT_CONFIG });
    const start = args.indexOf('--allowedTools');
    const tools: string[] = [];
    for (let i = start + 1; i < args.length && !args[i]!.startsWith('--'); i++) tools.push(args[i]!);
    expect(tools).toEqual(['Read', 'Write', 'Edit', 'Glob', 'Grep']);
    expect(tools.some((t) => t.startsWith('Bash'))).toBe(false);
  });
});

describe('Stream parsing', () => {
  it('Cost captured', async () => {
    const { spawn } = fakeSpawn({ lines: [assistantLine('hi'), { type: 'result', total_cost_usd: 0.42, is_error: false }] });
    const events: ClaudeEvent[] = [];
    const result = await runClaude({ args: ['-p', 'x'], cwd: '.', spawn, onEvent: (e) => events.push(e) });
    expect(events).toContainEqual({ type: 'log', text: 'hi', stream: 'stdout' });
    expect(result.costUsd).toBe(0.42);
    expect(result.isError).toBe(false);
    expect(result.exitCode).toBe(0);
  });

  it('Garbage line: logged raw, run continues', async () => {
    const { spawn } = fakeSpawn({ lines: ['not json', resultLine(0.1)] });
    const events: ClaudeEvent[] = [];
    const result = await runClaude({ args: [], cwd: '.', spawn, onEvent: (e) => events.push(e) });
    expect(events[0]).toEqual({ type: 'log', text: 'not json', stream: 'stdout' });
    expect(result.costUsd).toBe(0.1);
  });

  it('result without cost defaults to 0; non-zero exit is an error', async () => {
    const { spawn } = fakeSpawn({ lines: [{ type: 'result', is_error: false }], exitCode: 1 });
    const result = await runClaude({ args: [], cwd: '.', spawn, onEvent: () => undefined });
    expect(result).toEqual({ exitCode: 1, costUsd: 0, isError: true });
  });

  it('parses tool use, init and unknown events defensively', () => {
    expect(
      parseStreamLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'a.ts' } }] } })),
    ).toEqual([{ type: 'log', text: '→ Edit a.ts', stream: 'stdout' }]);
    expect(parseStreamLine(JSON.stringify({ type: 'system', subtype: 'init', model: 'm' }))[0]).toMatchObject({ type: 'log' });
    expect(parseStreamLine(JSON.stringify({ type: 'user', message: {} }))).toEqual([]);
    expect(parseStreamLine('{"type":"brand_new"}')).toEqual([{ type: 'log', text: '{"type":"brand_new"}', stream: 'stdout' }]);
    expect(parseStreamLine('   ')).toEqual([]);
    expect(parseStreamLine('[1,2]')).toEqual([{ type: 'log', text: '[1,2]', stream: 'stdout' }]);
  });

  it('forwards stderr lines as logs', async () => {
    const { spawn, calls } = fakeSpawn({ hang: true });
    const events: ClaudeEvent[] = [];
    const done = runClaude({ args: [], cwd: '.', spawn, onEvent: (e) => events.push(e) });
    await new Promise((r) => setImmediate(r));
    calls[0]!.child.stderr.write('warning: thing\n');
    calls[0]!.child.exit(0);
    await done;
    expect(events).toContainEqual({ type: 'log', text: 'warning: thing', stream: 'stderr' });
  });
});

describe('Windows kill command', () => {
  it('uses taskkill /T /F on win32', () => {
    expect(killCommand(123, 'win32')).toEqual({ kind: 'exec', command: 'taskkill', args: ['/PID', '123', '/T', '/F'] });
  });

  it('signals the process group elsewhere', () => {
    expect(killCommand(123, 'linux')).toEqual({ kind: 'group', pid: 123 });
  });
});

describe('Windows launch resolution', () => {
  const shim = '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n';

  it('extracts the script from an npm .cmd shim', () => {
    expect(scriptFromCmdShim(shim, 'C:\\npm')).toBe('C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js');
    expect(scriptFromCmdShim('echo hi', 'C:\\npm')).toBeUndefined();
  });

  it('prefers a native exe on PATH', () => {
    const files = new Set(['C:\\bin\\claude.exe']);
    const launch = resolveClaudeLaunch('win32', { PATH: 'C:\\bin', PATHEXT: '.EXE;.CMD' }, {
      existsSync: (p) => files.has(p),
      readFileSync: () => '',
    });
    expect(launch).toEqual({ command: 'C:\\bin\\claude.exe', prefixArgs: [], shell: false, promptViaStdin: false });
  });

  it('runs the shim script with node instead of a shell', () => {
    const files = new Set(['C:\\npm\\claude.cmd', 'C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js']);
    const launch = resolveClaudeLaunch(
      'win32',
      { Path: 'C:\\npm', PATHEXT: '.EXE;.CMD' },
      { existsSync: (p) => files.has(p), readFileSync: () => shim },
      'C:\\node\\node.exe',
    );
    expect(launch.command).toBe('C:\\node\\node.exe');
    expect(launch.shell).toBe(false);
    expect(argsForLaunch(launch, ['-p', 'multi\nline']).argv).toEqual([
      'C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js',
      '-p',
      'multi\nline',
    ]);
  });

  it('falls back to a shell launch with the prompt on stdin', () => {
    const launch = resolveClaudeLaunch('win32', { PATH: 'C:\\x', PATHEXT: '.CMD' }, {
      existsSync: (p) => p === 'C:\\x\\claude.cmd',
      readFileSync: () => 'weird shim',
    });
    expect(launch).toMatchObject({ shell: true, promptViaStdin: true });
    const { argv, stdinText } = argsForLaunch(launch, ['-p', 'say "hi"\nplease', '--allowedTools', 'Bash(npm run *)']);
    expect(stdinText).toBe('say "hi"\nplease');
    expect(argv).toEqual(['"-p"', '"--allowedTools"', '"Bash(npm run *)"']);
  });

  it('is plain "claude" on other platforms', () => {
    expect(resolveClaudeLaunch('darwin', {})).toEqual({ command: 'claude', prefixArgs: [], shell: false, promptViaStdin: false });
  });
});

describe('Per-run model for plans', () => {
  it('Plan run uses the override and still has no shell', () => {
    const args = buildPlanArgs('plan it', { ...DEFAULT_CONFIG, model: 'sonnet' }, 'opus');
    expect(args[args.indexOf('--model') + 1]).toBe('opus');
    expect(args.some((a) => a.startsWith('Bash'))).toBe(false);
    const fallback = buildPlanArgs('plan it', { ...DEFAULT_CONFIG, model: 'sonnet' });
    expect(fallback[fallback.indexOf('--model') + 1]).toBe('sonnet');
  });
});
