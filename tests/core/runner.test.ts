import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ClaudeChild } from '../../src/core/claude.js';
import { mergeConfig, type RalphConfig } from '../../src/core/config.js';
import { runLogPath, type RunEvent } from '../../src/core/events.js';
import { createRunner, safeCommitMessage, type RunnerDeps } from '../../src/core/runner.js';
import { PlanRun, ValidateRun } from '../../src/core/runs.js';
import type { ExecFn } from '../../src/core/validators.js';
import { assistantLine, fakeSpawnClaude, resultLine, type Script } from '../fakes/fake-claude.js';
import { tempDir, writeTree } from './helpers.js';

const TASKS = ['# Tasks', '', '## 1. Setup', '- [ ] 1.1 First task', '  - **Test plan:** it works', '- [ ] 1.2 Second task', ''].join('\n');

async function repo(tasks = TASKS): Promise<string> {
  const dir = await tempDir('ralph-runner-');
  await writeTree(dir, {
    'openspec/changes/demo/tasks.md': tasks,
    'openspec/changes/demo/proposal.md': '# Proposal',
    'openspec/changes/demo/specs/core/spec.md': '# spec',
  });
  return dir;
}

function config(overrides: Record<string, unknown> = {}): RalphConfig {
  return mergeConfig({ validators: [{ id: 'test', command: 'npm run test' }], ...overrides }, []);
}

/** Validator exec that answers from a list of pass/fail results, repeating the last one. */
function scriptedExec(passes: boolean[]): { exec: ExecFn; commands: string[] } {
  const commands: string[] = [];
  let i = 0;
  const exec: ExecFn = async (command) => {
    commands.push(command);
    if (command.startsWith('git')) return { exitCode: 0, output: '' };
    const pass = passes[Math.min(i, passes.length - 1)];
    i += 1;
    return pass ? { exitCode: 0, output: 'all good' } : { exitCode: 1, output: `FAIL\nExpected 3, got 2 (run ${i})` };
  };
  return { exec, commands };
}

function deps(script: Script | ((n: number) => Script), passes: boolean[], extra: Partial<RunnerDeps> = {}) {
  const claude = fakeSpawnClaude(script);
  const validators = scriptedExec(passes);
  return {
    claude,
    validators,
    deps: { spawnClaude: claude.spawnClaude, exec: validators.exec, ...extra } satisfies Partial<RunnerDeps>,
  };
}

const ok: Script = { lines: [assistantLine('working'), resultLine(0.1)] };

function statusOf(events: readonly RunEvent[], taskId: string): string | undefined {
  const fin = events.filter((e) => e.type === 'task_finished' && e.taskId === taskId).pop();
  return fin && fin.type === 'task_finished' ? fin.status : undefined;
}

describe('Single-pass mode', () => {
  it('One attempt only: failure leaves the box open', async () => {
    const root = await repo();
    const d = deps(ok, [false]);
    const runner = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: d.deps });
    const status = await runner.start();
    expect(d.claude.calls).toHaveLength(1);
    expect(runner.getTaskStatus('1.1')).toBe('failed');
    expect(statusOf(runner.events, '1.1')).toBe('failed');
    expect(status).toBe('failed');
    expect(await readFile(path.join(root, 'openspec/changes/demo/tasks.md'), 'utf8')).toContain('- [ ] 1.1');
  });

  it('Pass ticks the box', async () => {
    const root = await repo();
    const d = deps(ok, [true]);
    const runner = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.2'], mode: 'single', deps: d.deps });
    expect(await runner.start()).toBe('completed');
    expect(runner.getTaskStatus('1.2')).toBe('done');
    const md = await readFile(path.join(root, 'openspec/changes/demo/tasks.md'), 'utf8');
    expect(md).toContain('- [x] 1.2');
    expect(md).toContain('- [ ] 1.1');
  });

  it('continues to the next task after a failure', async () => {
    const root = await repo();
    const d = deps(ok, [false, true]);
    const runner = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.2', '1.1'], mode: 'single', deps: d.deps });
    await runner.start();
    expect(d.claude.calls).toHaveLength(2);
    // file order: 1.1 runs first (fails), then 1.2 (passes)
    expect(runner.getTaskStatus('1.1')).toBe('failed');
    expect(runner.getTaskStatus('1.2')).toBe('done');
  });

  it('reverts checkbox edits Claude made and passes spec paths in the prompt', async () => {
    const root = await repo();
    const tasksFile = path.join(root, 'openspec/changes/demo/tasks.md');
    const d = deps(
      {
        lines: [resultLine(0.1)],
        onSpawn: async () => {
          const md = await readFile(tasksFile, 'utf8');
          await writeFile(tasksFile, md.replace('- [ ] 1.1', '- [x] 1.1').replace('- [ ] 1.2', '- [x] 1.2') + '\nnote from claude\n');
        },
      },
      [false],
    );
    const runner = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: d.deps });
    await runner.start();
    const md = await readFile(tasksFile, 'utf8');
    expect(md).toContain('- [ ] 1.1');
    expect(md).toContain('- [ ] 1.2');
    expect(md).toContain('note from claude');
    const prompt = d.claude.calls[0]!.args[1]!;
    expect(prompt).toContain('openspec/changes/demo/specs/core/spec.md');
    expect(prompt).toContain('openspec/changes/demo/proposal.md');
    expect(d.claude.calls[0]!.cwd).toBe(root);
  });

  it('skips tasks that are already done', async () => {
    const root = await repo(TASKS.replace('- [ ] 1.1', '- [x] 1.1'));
    const d = deps(ok, [true]);
    const runner = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: d.deps });
    expect(await runner.start()).toBe('completed');
    expect(d.claude.calls).toHaveLength(0);
  });
});

describe('Loop mode', () => {
  it('Passes on third attempt, with failure output fed back', async () => {
    const root = await repo();
    const d = deps(ok, [false, false, true]);
    const runner = createRunner({ root, config: config({ maxAttemptsPerTask: 5 }), change: 'demo', taskIds: ['1.1'], mode: 'loop', deps: d.deps });
    expect(await runner.start()).toBe('completed');
    expect(d.claude.calls).toHaveLength(3);
    expect(runner.getTaskStatus('1.1')).toBe('done');
    expect(d.claude.calls[0]!.args[1]).not.toContain('Previous attempt failed');
    expect(d.claude.calls[1]!.args[1]).toContain('Previous attempt failed');
    expect(d.claude.calls[1]!.args[1]).toContain('Expected 3, got 2');
  });

  it('Blocked stops the run', async () => {
    const root = await repo();
    const d = deps(ok, [false]);
    const runner = createRunner({
      root,
      config: config({ maxAttemptsPerTask: 2 }),
      change: 'demo',
      taskIds: ['1.1', '1.2'],
      mode: 'loop',
      deps: d.deps,
    });
    expect(await runner.start()).toBe('blocked');
    expect(runner.status).toBe('blocked');
    expect(runner.getTaskStatus('1.1')).toBe('blocked');
    expect(runner.events.filter((e) => e.type === 'attempt_started' && e.taskId === '1.1')).toHaveLength(2);
    expect(runner.events.some((e) => e.type === 'task_started' && e.taskId === '1.2')).toBe(false);
    expect(d.claude.calls).toHaveLength(2);
  });
});

describe('Budget and stop', () => {
  it('Budget reached', async () => {
    const root = await repo();
    const d = deps({ lines: [resultLine(0.6)] }, [false]);
    const runner = createRunner({ root, config: config({ runBudgetUsd: 1 }), change: 'demo', taskIds: ['1.1'], mode: 'loop', deps: d.deps });
    expect(await runner.start()).toBe('budget_exceeded');
    expect(d.claude.calls).toHaveLength(2);
    // the second attempt was told how much budget is left
    expect(d.claude.calls[1]!.args.slice(-1)[0]).toBe('0.4');
    const fin = runner.events.at(-1);
    expect(fin).toMatchObject({ type: 'run_finished', status: 'budget_exceeded', totalCostUsd: 1.2 });
  });

  it('User stop kills the hanging process', async () => {
    const root = await repo();
    const killed: ClaudeChild[] = [];
    const d = deps({ hang: true }, [true], { kill: (child) => killed.push(child) });
    const runner = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1', '1.2'], mode: 'loop', deps: d.deps });
    const done = runner.start();
    await vi.waitFor(() => expect(d.claude.calls).toHaveLength(1), { timeout: 15_000, interval: 50 });
    runner.stop();
    expect(await done).toBe('stopped');
    expect(killed).toEqual([d.claude.calls[0]!.child]);
    expect(runner.status).toBe('stopped');
    expect(d.validators.commands).toEqual([]);
    expect(runner.events.at(-1)).toMatchObject({ type: 'run_finished', status: 'stopped' });
  });
});

describe('Run log', () => {
  it('Log file written: JSON lines from run_started to run_finished', async () => {
    const root = await repo();
    const d = deps(ok, [true]);
    const runner = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: d.deps });
    const seen: RunEvent[] = [];
    runner.subscribe((e) => seen.push(e));
    await runner.start();
    const lines = (await readFile(runLogPath(root, runner.id), 'utf8')).trim().split('\n');
    const parsed = lines.map((l) => JSON.parse(l) as RunEvent);
    expect(parsed[0]!.type).toBe('run_started');
    expect(parsed.at(-1)!.type).toBe('run_finished');
    const types = new Set(parsed.map((e) => e.type));
    for (const t of ['task_started', 'attempt_started', 'log', 'validator_result', 'task_finished']) expect(types).toContain(t);
    expect(seen).toEqual(parsed);
  });

  it('replays past events to late subscribers', async () => {
    const root = await repo();
    const runner = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: deps(ok, [true]).deps });
    await runner.start();
    const replayed: RunEvent[] = [];
    runner.subscribe((e) => replayed.push(e), 0);
    expect(replayed).toEqual(runner.events);
    const partial: RunEvent[] = [];
    runner.subscribe((e) => partial.push(e), 2);
    expect(partial[0]!.seq).toBe(2);
  });
});

describe('Optional checkpoint commits', () => {
  it('Off by default: no git command', async () => {
    const root = await repo();
    const d = deps(ok, [true]);
    const runner = createRunner({ root, config: config({ isolation: 'none' }), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: d.deps });
    await runner.start();
    expect(runner.getTaskStatus('1.1')).toBe('done');
    expect(d.validators.commands.some((c) => c.startsWith('git'))).toBe(false);
  });

  it('On: git add -A and commit with the task id and title', async () => {
    const root = await repo();
    const d = deps(ok, [true]);
    const runner = createRunner({ root, config: config({ checkpointCommits: true, isolation: 'none' }), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: d.deps });
    await runner.start();
    expect(d.validators.commands).toContain('git add -A');
    expect(d.validators.commands).toContain('git commit -m "ralph: 1.1 First task"');
  });

  it('sanitizes commit messages', () => {
    expect(safeCommitMessage('ralph: 1.1 Use "$HOME" `x` 100%!')).toBe('ralph: 1.1 Use HOME x 100');
  });
});

describe('Plan and validate runs', () => {
  it('New change reported', async () => {
    const root = await repo();
    const { spawnClaude, calls } = fakeSpawnClaude({
      lines: [resultLine(0.2)],
      onSpawn: (_args, cwd) => writeTree(cwd, { 'openspec/changes/new-thing/tasks.md': '- [ ] 1.1 X' }),
    });
    const run = new PlanRun({ root, config: config(), idea: 'add dark mode', deps: { spawnClaude } });
    expect(await run.start()).toBe('completed');
    expect(run.events.at(-1)).toMatchObject({ type: 'run_finished', newChanges: ['new-thing'] });
    expect(calls[0]!.args[1]).toContain('add dark mode');
    expect(calls[0]!.args.some((a) => a.startsWith('Bash'))).toBe(false);
  });

  it('validate run emits validator_result per validator', async () => {
    const root = await repo();
    const run = new ValidateRun({
      root,
      config: config({ validators: [{ id: 'test', command: 't' }, { id: 'lint', command: 'l' }] }),
      deps: { exec: async (c) => ({ exitCode: c === 't' ? 0 : 1, output: c }) },
    });
    expect(await run.start()).toBe('failed');
    const results = run.events.filter((e) => e.type === 'validator_result');
    expect(results.map((r) => (r.type === 'validator_result' ? [r.id, r.passed] : null))).toEqual([
      ['test', true],
      ['lint', false],
    ]);
  });
});

describe('Per-run model', () => {
  it('Override for one run', async () => {
    const root = await repo();
    const d = deps(ok, [true]);
    const cfg = config({ model: 'sonnet' });
    const first = createRunner({ root, config: cfg, change: 'demo', taskIds: ['1.1'], mode: 'single', model: 'haiku', deps: d.deps });
    await first.start();
    const args = d.claude.calls[0]!.args;
    expect(args[args.indexOf('--model') + 1]).toBe('haiku');
    expect(first.events[0]).toMatchObject({ type: 'run_started', model: 'haiku' });
    const second = createRunner({ root, config: cfg, change: 'demo', taskIds: ['1.2'], mode: 'single', deps: d.deps });
    await second.start();
    const args2 = d.claude.calls[1]!.args;
    expect(args2[args2.indexOf('--model') + 1]).toBe('sonnet');
    expect(second.events[0]).toMatchObject({ model: 'sonnet' });
  });

  it('no model anywhere: no --model and no model in run_started', async () => {
    const root = await repo();
    const d = deps(ok, [true]);
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: d.deps });
    await run.start();
    expect(d.claude.calls[0]!.args).not.toContain('--model');
    expect(run.events[0]).not.toHaveProperty('model');
  });
});
