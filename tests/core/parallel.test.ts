import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClaudeChild } from '../../src/core/claude.js';
import { mergeConfig } from '../../src/core/config.js';
import { createRunner } from '../../src/core/runner.js';
import type { ExecFn } from '../../src/core/validators.js';
import { worktreesDir } from '../../src/core/worktree.js';
import { fakeSpawnClaude, resultLine, type FakeChild, type Script } from '../fakes/fake-claude.js';
import { git, gitAvailable, initRepo, isolateGitConfig, status } from './git-helpers.js';
import { tempDir, writeTree } from './helpers.js';

const WAIT = { timeout: 15_000, interval: 20 };
const TASKS = '## 1. S\n- [ ] 1.1 First\n- [ ] 1.2 Second\n- [ ] 1.3 Third\n';
const pass: ExecFn = async () => ({ exitCode: 0, output: 'ok' });

beforeEach(async () => {
  process.env.RALPH_GUI_HOME = await tempDir('ralph-home-');
});

function config(overrides: Record<string, unknown> = {}) {
  return mergeConfig({ validators: [{ id: 'test', command: 't' }], worktreeSetup: 'none', ...overrides }, []);
}

const taskOf = (args: string[]): string => /## Task (\d+(?:\.\d+)*)/.exec(args[1] ?? '')?.[1] ?? '?';
const killExit = (child: ClaudeChild) => (child as FakeChild).exit(1);

function noWorktreesLeft(root: string): boolean {
  const dir = worktreesDir(root);
  return !existsSync(dir) || readdirSync(dir).length === 0;
}

describe.skipIf(!gitAvailable)('Parallel agents', () => {
  beforeAll(isolateGitConfig);

  it('Two at a time: the third task starts only when one finishes', async () => {
    const root = await initRepo({ 'openspec/changes/demo/tasks.md': TASKS });
    const claude = fakeSpawnClaude({ hang: true });
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1', '1.2', '1.3'], mode: 'single', agents: 2, deps: { spawnClaude: claude.spawnClaude, exec: pass, kill: killExit } });
    const done = run.start();
    await vi.waitFor(() => expect(claude.calls).toHaveLength(2), WAIT);
    await new Promise((r) => setTimeout(r, 300));
    expect(claude.calls).toHaveLength(2);
    expect(claude.calls.map((c) => taskOf(c.args))).toEqual(['1.1', '1.2']);
    claude.calls[0]!.child.exit(0);
    await vi.waitFor(() => expect(claude.calls).toHaveLength(3), WAIT);
    expect(taskOf(claude.calls[2]!.args)).toBe('1.3');
    claude.calls[1]!.child.exit(0);
    claude.calls[2]!.child.exit(0);
    expect(await done).toBe('completed');
  });

  it('Isolated edits in separate folders outside the repo; one commit per task, in landing order', async () => {
    const root = await initRepo({ 'openspec/changes/demo/tasks.md': TASKS });
    const cwds: string[] = [];
    const claude = fakeSpawnClaude((_n, args): Script => ({
      lines: [resultLine(0.1)],
      onSpawn: async (_a, cwd) => {
        cwds.push(cwd);
        await writeTree(cwd, { [`out-${taskOf(args)}.txt`]: taskOf(args) });
        expect(existsSync(path.join(root, `out-${taskOf(args)}.txt`))).toBe(false);
      },
    }));
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1', '1.2'], mode: 'single', agents: 2, deps: { spawnClaude: claude.spawnClaude, exec: pass } });
    expect(await run.start()).toBe('completed');
    expect(new Set(cwds).size).toBe(2);
    for (const cwd of cwds) expect(path.resolve(cwd).startsWith(path.resolve(root))).toBe(false);
    expect(git(root, 'rev-list', '--count', 'main..HEAD')).toBe('2');
    const subjects = git(root, 'log', '--format=%s', 'main..HEAD').split('\n').reverse();
    expect(subjects.sort()).toEqual(['ralph: 1.1 First', 'ralph: 1.2 Second']);
    for (const c of git(root, 'rev-list', 'main..HEAD').split('\n')) {
      const files = git(root, 'show', '--name-only', '--format=', c).split('\n').sort();
      expect(files).toHaveLength(2);
      expect(files).toContain('openspec/changes/demo/tasks.md');
    }
    const md = readFileSync(path.join(root, 'openspec/changes/demo/tasks.md'), 'utf8');
    expect(md).toContain('- [x] 1.1');
    expect(md).toContain('- [x] 1.2');
    expect(status(root)).toBe('');
    expect(noWorktreesLeft(root)).toBe(true);
    expect((run.events.filter((e) => e.type === 'task_finished') as Array<{ commit?: string }>).every((e) => e.commit)).toBe(true);
  });

  it('Linked node_modules: readable during the task, never committed, real one kept', async () => {
    const root = await initRepo({ '.gitignore': 'node_modules/\n', 'openspec/changes/demo/tasks.md': TASKS });
    await writeTree(root, { 'node_modules/pkg/index.js': 'dep' });
    let seen = '';
    const claude = fakeSpawnClaude({
      lines: [resultLine(0.1)],
      onSpawn: async (_a, cwd) => {
        seen = readFileSync(path.join(cwd, 'node_modules/pkg/index.js'), 'utf8');
        await writeTree(cwd, { 'src.txt': 'x' });
      },
    });
    const run = createRunner({ root, config: config({ worktreeSetup: 'link' }), change: 'demo', taskIds: ['1.1', '1.2'], mode: 'single', agents: 2, deps: { spawnClaude: claude.spawnClaude, exec: pass } });
    expect(await run.start()).toBe('completed');
    expect(seen).toBe('dep');
    expect(git(root, 'log', '--name-only', '--format=', 'main..HEAD')).not.toContain('node_modules');
    expect(readFileSync(path.join(root, 'node_modules/pkg/index.js'), 'utf8')).toBe('dep');
  });

  async function conflictRun(mode: 'single' | 'loop', overrides: Record<string, unknown> = {}) {
    const root = await initRepo({ 'a.txt': 'base\n', 'openspec/changes/demo/tasks.md': TASKS });
    let secondCalls = 0;
    const claude = fakeSpawnClaude((_n, args): Script => {
      const id = taskOf(args);
      if (id === '1.1') return { lines: [resultLine(0.1)], onSpawn: (_a, cwd) => writeTree(cwd, { 'a.txt': 'one\n' }) };
      secondCalls += 1;
      // 1.2's first attempt finishes after 1.1 has landed; its resolution call writes a clean merge.
      return secondCalls === 1
        ? { hang: true, onSpawn: (_a, cwd) => writeTree(cwd, { 'a.txt': 'two\n' }) }
        : { lines: [resultLine(0.1)], onSpawn: (_a, cwd) => writeTree(cwd, { 'a.txt': 'one and two\n' }) };
    });
    const run = createRunner({ root, config: config(overrides), change: 'demo', taskIds: ['1.1', '1.2'], mode, agents: 2, deps: { spawnClaude: claude.spawnClaude, exec: pass } });
    const done = run.start();
    await vi.waitFor(() => expect(run.getTaskStatus('1.1')).toBe('done'), WAIT);
    claude.calls.find((c) => taskOf(c.args) === '1.2')!.child.exit(0);
    return { root, run, claude, status: await done };
  }

  it('Conflicts do not use attempts', async () => {
    const { root, run, claude, status: s } = await conflictRun('loop', { maxAttemptsPerTask: 1 });
    expect(s).toBe('completed');
    expect(run.getTaskStatus('1.2')).toBe('done');
    expect(run.events.find((e) => e.type === 'task_finished' && e.taskId === '1.2')).toMatchObject({ attempts: 1, conflicts: 1 });
    expect(readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('one and two\n');
    expect(claude.calls.filter((c) => taskOf(c.args) === '1.2')).toHaveLength(2);
    expect(status(root)).toBe('');
  });

  it('single-pass also resolves conflicts instead of failing', async () => {
    const { run, status: s } = await conflictRun('single');
    expect(s).toBe('completed');
    expect(run.getTaskStatus('1.2')).toBe('done');
  });

  it('Conflict retries exhausted: conflict, run failed (not blocked), tree clean', async () => {
    const { root, run, status: s } = await conflictRun('single', { maxConflictRetries: 0 });
    expect(run.getTaskStatus('1.1')).toBe('done');
    expect(run.getTaskStatus('1.2')).toBe('conflict');
    expect(s).toBe('failed');
    expect(readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('one\n');
    expect(status(root)).toBe('');
    expect(noWorktreesLeft(root)).toBe(true);
  });

  it('Budget split across agents', async () => {
    const root = await initRepo({ 'openspec/changes/demo/tasks.md': TASKS });
    const claude = fakeSpawnClaude({ lines: [resultLine(0)] });
    const run = createRunner({ root, config: config({ runBudgetUsd: 4 }), change: 'demo', taskIds: ['1.1', '1.2'], mode: 'single', agents: 2, deps: { spawnClaude: claude.spawnClaude, exec: pass } });
    await run.start();
    for (const c of claude.calls) expect(c.args.slice(-2)).toEqual(['--max-budget-usd', '2']);
  });

  it('Stop kills all agents and removes worktrees', async () => {
    const root = await initRepo({ 'openspec/changes/demo/tasks.md': TASKS });
    const killed: ClaudeChild[] = [];
    const claude = fakeSpawnClaude({ hang: true });
    const run = createRunner({
      root,
      config: config(),
      change: 'demo',
      taskIds: ['1.1', '1.2', '1.3'],
      mode: 'loop',
      agents: 3,
      deps: { spawnClaude: claude.spawnClaude, exec: pass, kill: (c) => { killed.push(c); killExit(c); } },
    });
    const done = run.start();
    await vi.waitFor(() => expect(claude.calls).toHaveLength(3), WAIT);
    run.stop();
    expect(await done).toBe('stopped');
    expect(killed).toHaveLength(3);
    expect(noWorktreesLeft(root)).toBe(true);
    expect(status(root)).toBe('');
  });
});

describe('Parallel agents need git', () => {
  it('Requires branch isolation', async () => {
    const root = await tempDir('ralph-par-nogit-');
    await writeTree(root, { 'openspec/changes/demo/tasks.md': TASKS });
    const claude = fakeSpawnClaude({ lines: [resultLine(0)] });
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', agents: 2, deps: { spawnClaude: claude.spawnClaude, exec: pass } });
    expect(await run.start()).toBe('error');
    expect(run.events.at(-1)).toMatchObject({ error: expect.stringContaining('branch isolation') });
    expect(claude.calls).toHaveLength(0);
  });
});
