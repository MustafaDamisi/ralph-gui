import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClaudeChild } from '../../src/core/claude.js';
import { mergeConfig, type RalphConfig } from '../../src/core/config.js';
import { runLogPath } from '../../src/core/events.js';
import { readRunState } from '../../src/core/run-state.js';
import { checkResume, createRunner, resumeRunner, type ImplementRun } from '../../src/core/runner.js';
import type { ExecFn } from '../../src/core/validators.js';
import { worktreesDir } from '../../src/core/worktree.js';
import { fakeSpawnClaude, resultLine, type FakeChild, type Script } from '../fakes/fake-claude.js';
import { git, gitAvailable, initRepo, isolateGitConfig, status } from './git-helpers.js';
import { tempDir, writeTree } from './helpers.js';

const WAIT = { timeout: 15_000, interval: 20 };
const TASKS = '## 1. S\n- [ ] 1.1 First\n- [ ] 1.2 Second\n- [ ] 1.3 Third\n';
const FILES = { 'openspec/changes/demo/tasks.md': TASKS, 'openspec/changes/demo/proposal.md': '# Demo' };
const pass: ExecFn = async () => ({ exitCode: 0, output: 'ok' });
const killExit = (child: ClaudeChild) => (child as FakeChild).exit(1);
const taskOf = (args: string[]): string => /## Task (\d+(?:\.\d+)*)/.exec(args[1] ?? '')?.[1] ?? '?';
const budgetOf = (args: string[]): number => Number(args[args.indexOf('--max-budget-usd') + 1]);

function config(overrides: Record<string, unknown> = {}): RalphConfig {
  return mergeConfig({ validators: [{ id: 'test', command: 't' }], worktreeSetup: 'none', ...overrides }, []);
}

/** A Claude that writes `out-<task>-<call>.txt`, prints a result costing `cost`, and hangs when `hang(call)`. */
function claudeFor(cost: number, hang: (call: number) => boolean = () => false) {
  return fakeSpawnClaude((call, args): Script => ({
    lines: [resultLine(cost)],
    hang: hang(call),
    onSpawn: (_a, cwd) => writeTree(cwd, { [`out-${taskOf(args)}-${call}.txt`]: 'x' }),
  }));
}

beforeEach(async () => {
  process.env.RALPH_GUI_HOME = await tempDir('ralph-home-');
});

/**
 * A paused sequential run: 1.1 passes, 1.2 fails attempts 1 and 2 (graceful pause during attempt 2).
 * Three calls at $0.40 each: totalCostUsd 1.2. Budget 5, max attempts 3.
 */
async function pausedSequentialRun(): Promise<{ root: string; run: ImplementRun }> {
  const root = await initRepo(FILES);
  let validation = 0;
  const exec: ExecFn = async () => (validation++ === 0 ? { exitCode: 0, output: 'ok' } : { exitCode: 1, output: `Expected 3, got 2 (check ${validation})` });
  const claude = claudeFor(0.4);
  const run = createRunner({ root, config: config({ maxAttemptsPerTask: 3 }), change: 'demo', taskIds: ['1.1', '1.2', '1.3'], mode: 'loop', deps: { spawnClaude: claude.spawnClaude, exec } });
  run.subscribe((e) => {
    if (e.type === 'attempt_started' && e.taskId === '1.2' && e.attempt === 2) run.pause();
  });
  expect(await run.start()).toBe('paused');
  return { root, run };
}

describe.skipIf(!gitAvailable)('Pause', () => {
  beforeAll(isolateGitConfig);

  it('Graceful pause between tasks', async () => {
    const root = await initRepo(FILES);
    const claude = claudeFor(0.1, (call) => call === 0);
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1', '1.2', '1.3'], mode: 'loop', deps: { spawnClaude: claude.spawnClaude, exec: pass } });
    const done = run.start();
    await vi.waitFor(() => expect(claude.calls).toHaveLength(1), WAIT);
    run.pause();
    expect(run.events.some((e) => e.type === 'log' && e.text.includes('pausing after the current attempt'))).toBe(true);
    claude.calls[0]!.child.exit(0);
    expect(await done).toBe('paused');
    expect(run.getTaskStatus('1.1')).toBe('done');
    expect(run.events.some((e) => e.type === 'task_started' && e.taskId === '1.2')).toBe(false);
    expect(claude.calls).toHaveLength(1);
    expect(run.events.at(-1)).toMatchObject({ type: 'run_paused', status: 'paused' });
    expect(run.events.some((e) => e.type === 'run_finished')).toBe(false);
    const state = readRunState(root, run.id);
    expect(state).toMatchObject({ status: 'paused', taskStatus: { '1.1': 'done' } });
    expect(state.lastGoodCommit).toBe(git(root, 'rev-parse', 'HEAD'));
  });

  it('Pause now does not use an attempt', async () => {
    const root = await initRepo(FILES);
    // Attempt 1 fails validation; attempt 2 hangs until killed.
    const claude = claudeFor(0.1, (call) => call === 1);
    const kill = vi.fn(killExit);
    const exec: ExecFn = async () => ({ exitCode: 1, output: 'FAIL' });
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'loop', deps: { spawnClaude: claude.spawnClaude, exec, kill } });
    const done = run.start();
    await vi.waitFor(() => expect(claude.calls).toHaveLength(2), WAIT);
    run.pause(true);
    expect(await done).toBe('paused');
    expect(kill).toHaveBeenCalled();
    const state = readRunState(root, run.id);
    expect(state.status).toBe('paused');
    expect(state.attempts['1.1']).toBe(1);
    expect(state.taskStatus['1.1']).toBeUndefined();
    expect(state.lastFailure?.['1.1']?.[0]?.output).toBe('FAIL');
    expect(status(root)).toBe('');
  });

  it('Pause during a parallel run: running agents finish, nothing new starts, no worktrees remain', async () => {
    const root = await initRepo(FILES);
    const claude = claudeFor(0.1, (call) => call < 2);
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1', '1.2', '1.3'], mode: 'loop', agents: 2, deps: { spawnClaude: claude.spawnClaude, exec: pass } });
    const done = run.start();
    await vi.waitFor(() => expect(claude.calls).toHaveLength(2), WAIT);
    run.pause();
    for (const c of claude.calls) c.child.exit(0);
    expect(await done).toBe('paused');
    expect(run.getTaskStatus('1.1')).toBe('done');
    expect(run.getTaskStatus('1.2')).toBe('done');
    expect(claude.calls).toHaveLength(2);
    expect(readRunState(root, run.id).taskStatus).toEqual({ '1.1': 'done', '1.2': 'done' });
    const dir = worktreesDir(root);
    expect(!existsSync(dir) || readdirSync(dir).length === 0).toBe(true);
  });

  it('Stop wins over a pending pause', async () => {
    const root = await initRepo(FILES);
    const claude = claudeFor(0.1, () => true);
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'loop', deps: { spawnClaude: claude.spawnClaude, exec: pass, kill: killExit } });
    const done = run.start();
    await vi.waitFor(() => expect(claude.calls).toHaveLength(1), WAIT);
    run.pause();
    run.stop();
    expect(await done).toBe('stopped');
    expect(readRunState(root, run.id).status).toBe('finished');
  });
});

describe.skipIf(!gitAvailable)('Resume', () => {
  beforeAll(isolateGitConfig);

  it('Resume skips done tasks and keeps budget and attempts', async () => {
    const { root, run: paused } = await pausedSequentialRun();
    const state = readRunState(root, paused.id);
    expect(state).toMatchObject({ taskStatus: { '1.1': 'done' }, attempts: { '1.1': 1, '1.2': 2 } });
    expect(state.totalCostUsd).toBeCloseTo(1.2, 6);
    expect(await checkResume(root, state)).toBeUndefined();
    const logBefore = readFileSync(runLogPath(root, paused.id), 'utf8').trim().split('\n').length;

    const claude = claudeFor(0.1);
    const failing: ExecFn = async () => ({ exitCode: 1, output: 'still Expected 3, got 2' });
    const resumed = resumeRunner(state, { root, config: config({ maxAttemptsPerTask: 9, runBudgetUsd: 99 }), deps: { spawnClaude: claude.spawnClaude, exec: failing } });
    expect(resumed.id).toBe(paused.id);
    expect(await resumed.start()).toBe('blocked');

    expect(claude.calls.map((c) => taskOf(c.args))).toEqual(['1.2']); // never 1.1; blocked stops before 1.3
    expect(budgetOf(claude.calls[0]!.args)).toBeCloseTo(3.8, 6); // the snapshot's $5 budget, not today's $99
    expect(claude.calls[0]!.args[1]).toContain('Expected 3, got 2 (check 3)'); // the saved failure output
    expect(resumed.events[0]).toMatchObject({ type: 'run_resumed', status: 'running', seq: logBefore });
    expect(resumed.events.find((e) => e.type === 'attempt_started')).toMatchObject({ taskId: '1.2', attempt: 3 });
    const lines = readFileSync(runLogPath(root, paused.id), 'utf8').trim().split('\n');
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ type: 'run_finished', status: 'blocked', seq: lines.length - 1 });
    expect(readRunState(root, paused.id)).toMatchObject({ status: 'finished', attempts: { '1.2': 3 } });
  });

  it('Parallel resume recreates worktrees', async () => {
    const root = await initRepo(FILES);
    const first = claudeFor(0.1, () => true);
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1', '1.2'], mode: 'loop', agents: 2, deps: { spawnClaude: first.spawnClaude, exec: pass, kill: killExit } });
    const done = run.start();
    await vi.waitFor(() => expect(first.calls).toHaveLength(2), WAIT);
    run.pause(true);
    expect(await done).toBe('paused');
    const state = readRunState(root, run.id);
    expect(state.taskStatus).toEqual({});
    const head = git(root, 'rev-parse', 'HEAD');
    expect(await checkResume(root, state)).toBeUndefined();

    const second = claudeFor(0.1);
    const resumed = resumeRunner(state, { root, config: config(), deps: { spawnClaude: second.spawnClaude, exec: pass } });
    expect(await resumed.start()).toBe('completed');
    expect(second.calls).toHaveLength(2);
    const wtRoot = path.resolve(worktreesDir(root));
    for (const c of second.calls) expect(path.resolve(c.cwd).startsWith(wtRoot)).toBe(true);
    expect(git(root, 'rev-list', '--count', `${head}..HEAD`)).toBe('2');
    expect(readFileSync(path.join(root, 'openspec/changes/demo/tasks.md'), 'utf8')).toContain('- [x] 1.1');
    expect(readFileSync(path.join(root, 'openspec/changes/demo/tasks.md'), 'utf8')).toContain('- [x] 1.2');
  });
});

describe.skipIf(!gitAvailable)('Resume preconditions', () => {
  beforeAll(isolateGitConfig);

  it('tasks.md changed', async () => {
    const { root, run } = await pausedSequentialRun();
    const file = path.join(root, 'openspec/changes/demo/tasks.md');
    await writeTree(root, { 'openspec/changes/demo/tasks.md': readFileSync(file, 'utf8').replace('Second', 'Second, renamed') });
    const message = await checkResume(root, readRunState(root, run.id));
    expect(message).toContain('tasks.md changed');
    expect(message).toContain('start a new run');
  });

  it('Branch moved', async () => {
    const { root, run } = await pausedSequentialRun();
    await writeTree(root, { 'extra.txt': 'user work' });
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'user commit');
    expect(await checkResume(root, readRunState(root, run.id))).toContain('run branch moved');
  });

  it('Uncommitted changes refused; ticking boxes is fine', async () => {
    const { root, run } = await pausedSequentialRun();
    await writeTree(root, { 'scratch.txt': 'wip' });
    expect(await checkResume(root, readRunState(root, run.id))).toContain('uncommitted changes (scratch.txt)');
  });

  it('Only paused or interrupted runs, and the change must exist', async () => {
    const { root, run } = await pausedSequentialRun();
    const state = readRunState(root, run.id);
    expect(await checkResume(root, { ...state, status: 'finished' })).toContain('only paused or interrupted');
    expect(await checkResume(root, { ...state, change: 'gone' })).toContain('no longer exists');
  });
});
