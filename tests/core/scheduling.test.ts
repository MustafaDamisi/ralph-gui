import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeConfig } from '../../src/core/config.js';
import { createRunner } from '../../src/core/runner.js';
import type { ExecFn } from '../../src/core/validators.js';
import { fakeSpawnClaude, resultLine, type Script } from '../fakes/fake-claude.js';
import { gitAvailable, initRepo, isolateGitConfig } from './git-helpers.js';
import { tempDir, writeTree } from './helpers.js';

const WAIT = { timeout: 15_000, interval: 20 };
const taskOf = (args: string[]): string => /## Task (\d+(?:\.\d+)*)/.exec(args[1] ?? '')?.[1] ?? '?';
const pass: ExecFn = async () => ({ exitCode: 0, output: 'ok' });

beforeEach(async () => {
  process.env.RALPH_GUI_HOME = await tempDir('ralph-home-');
});

const task = (id: string, hints: { files?: string; after?: string } = {}) =>
  [`- [ ] ${id} Task ${id}`, `  - **Implementation:** x`, ...(hints.files ? [`  - **Files:** ${hints.files}`] : []), ...(hints.after ? [`  - **After:** ${hints.after}`] : [])].join('\n');

function config(overrides: Record<string, unknown> = {}) {
  return mergeConfig({ validators: [{ id: 't', command: 't' }], worktreeSetup: 'none', ...overrides }, []);
}

/** Every task writes its own file, so landing never conflicts; tests control timing via hang + exit. */
const ownFile = (hang: boolean) =>
  fakeSpawnClaude((_n, args): Script => ({ ...(hang ? { hang: true } : { lines: [resultLine(0.1)] }), onSpawn: (_a, cwd) => writeTree(cwd, { [`out-${taskOf(args)}.txt`]: 'x' }) }));

describe.skipIf(!gitAvailable)('File-aware scheduling', () => {
  beforeAll(isolateGitConfig);

  it('Overlapping files never run together', async () => {
    const tasks = [task('1.1', { files: 'site/styles.css' }), task('1.2', { files: 'site/' }), task('1.3', { files: 'docs/a.md' })].join('\n');
    const root = await initRepo({ 'openspec/changes/demo/tasks.md': `${tasks}\n` });
    const claude = ownFile(true);
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1', '1.2', '1.3'], mode: 'single', agents: 3, deps: { spawnClaude: claude.spawnClaude, exec: pass } });
    const done = run.start();
    await vi.waitFor(() => expect(claude.calls).toHaveLength(2), WAIT);
    await new Promise((r) => setTimeout(r, 300));
    expect(claude.calls.map((c) => taskOf(c.args))).toEqual(['1.1', '1.3']);
    expect(run.events.find((e) => e.type === 'task_waiting' && e.taskId === '1.2')).toMatchObject({ reason: 'files: site/styles.css' });
    claude.calls[0]!.child.exit(0);
    await vi.waitFor(() => expect(claude.calls).toHaveLength(3), WAIT);
    expect(taskOf(claude.calls[2]!.args)).toBe('1.2');
    claude.calls[1]!.child.exit(0);
    claude.calls[2]!.child.exit(0);
    expect(await done).toBe('completed');
    expect(run.events.filter((e) => e.type === 'task_waiting' && e.taskId === '1.2')).toHaveLength(1);
  });

  it('Later independent task moves ahead', async () => {
    const tasks = [task('1.1', { files: 'a.css' }), task('1.2', { files: 'a.css' }), task('1.3', { files: 'b.css' })].join('\n');
    const root = await initRepo({ 'openspec/changes/demo/tasks.md': `${tasks}\n` });
    const claude = ownFile(true);
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1', '1.2', '1.3'], mode: 'single', agents: 2, deps: { spawnClaude: claude.spawnClaude, exec: pass } });
    const done = run.start();
    await vi.waitFor(() => expect(claude.calls).toHaveLength(2), WAIT);
    expect(claude.calls.map((c) => taskOf(c.args))).toEqual(['1.1', '1.3']);
    for (const c of claude.calls) c.child.exit(0);
    await vi.waitFor(() => expect(claude.calls).toHaveLength(3), WAIT);
    claude.calls[2]!.child.exit(0);
    expect(await done).toBe('completed');
  });

  it('Test suite first: dependents start only after their dependency is done', async () => {
    const tasks = [task('1.1'), task('2.1', { after: '1.1' }), task('2.2', { after: '1.1' })].join('\n');
    const root = await initRepo({ 'openspec/changes/demo/tasks.md': `${tasks}\n` });
    const claude = ownFile(true);
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1', '2.1', '2.2'], mode: 'single', agents: 4, deps: { spawnClaude: claude.spawnClaude, exec: pass } });
    const done = run.start();
    await vi.waitFor(() => expect(claude.calls).toHaveLength(1), WAIT);
    await new Promise((r) => setTimeout(r, 300));
    expect(claude.calls.map((c) => taskOf(c.args))).toEqual(['1.1']);
    claude.calls[0]!.child.exit(0);
    await vi.waitFor(() => expect(claude.calls).toHaveLength(3), WAIT);
    expect(claude.calls.slice(1).map((c) => taskOf(c.args)).sort()).toEqual(['2.1', '2.2']);
    claude.calls[1]!.child.exit(0);
    claude.calls[2]!.child.exit(0);
    expect(await done).toBe('completed');
  });
});

describe('Task dependencies', () => {
  it('Failed dependency skips dependents (sequential, no git needed)', async () => {
    const root = await tempDir('ralph-deps-');
    await writeTree(root, { 'openspec/changes/demo/tasks.md': `${[task('1.1'), task('2.1', { after: '1.1' }), task('3.1')].join('\n')}\n` });
    const claude = fakeSpawnClaude((_n, args): Script => ({ lines: [resultLine(0.1)], onSpawn: (_a, cwd) => writeTree(cwd, { [`out-${taskOf(args)}.txt`]: 'x' }) }));
    const exec: ExecFn = async () => (claude.calls.length === 1 ? { exitCode: 1, output: 'FAIL' } : { exitCode: 0, output: 'ok' });
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1', '2.1', '3.1'], mode: 'single', deps: { spawnClaude: claude.spawnClaude, exec } });
    expect(await run.start()).toBe('failed');
    expect(run.getTaskStatus('1.1')).toBe('failed');
    expect(run.getTaskStatus('2.1')).toBe('skipped');
    expect(run.getTaskStatus('3.1')).toBe('done');
    expect(claude.calls.map((c) => taskOf(c.args))).toEqual(['1.1', '3.1']);
    expect(run.events.find((e) => e.type === 'task_finished' && e.taskId === '2.1')).toMatchObject({ attempts: 0 });
  });

  it('sequential order follows After: even when the dependency comes later in the file', async () => {
    const root = await tempDir('ralph-deps-');
    await writeTree(root, { 'openspec/changes/demo/tasks.md': `${[task('1.1', { after: '1.2' }), task('1.2')].join('\n')}\n` });
    const claude = fakeSpawnClaude({ lines: [resultLine(0.1)] });
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1', '1.2'], mode: 'single', deps: { spawnClaude: claude.spawnClaude, exec: pass } });
    expect(await run.start()).toBe('completed');
    expect(claude.calls.map((c) => taskOf(c.args))).toEqual(['1.2', '1.1']);
  });

  it('Cycle: both skipped, no Claude, error names them', async () => {
    const root = await tempDir('ralph-deps-');
    await writeTree(root, { 'openspec/changes/demo/tasks.md': `${[task('1.1', { after: '1.2' }), task('1.2', { after: '1.1' })].join('\n')}\n` });
    const claude = fakeSpawnClaude({ lines: [resultLine(0.1)] });
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1', '1.2'], mode: 'single', deps: { spawnClaude: claude.spawnClaude, exec: pass } });
    expect(await run.start()).toBe('failed');
    expect(run.getTaskStatus('1.1')).toBe('skipped');
    expect(run.getTaskStatus('1.2')).toBe('skipped');
    expect(claude.calls).toHaveLength(0);
    const err = run.events.find((e) => e.type === 'log' && e.text.includes('After: cycle'));
    expect(err && err.type === 'log' ? err.text : '').toMatch(/1\.1.*1\.2|1\.2.*1\.1/);
  });

  it('unknown and unselected dependencies only warn', async () => {
    const root = await tempDir('ralph-deps-');
    await writeTree(root, { 'openspec/changes/demo/tasks.md': `${[task('1.1'), task('2.1', { after: '1.1, 9.9' })].join('\n')}\n` });
    const claude = fakeSpawnClaude({ lines: [resultLine(0.1)] });
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['2.1'], mode: 'single', deps: { spawnClaude: claude.spawnClaude, exec: pass } });
    expect(await run.start()).toBe('completed');
    const logs = run.events.filter((e) => e.type === 'log').map((e) => (e.type === 'log' ? e.text : ''));
    expect(logs.some((t) => t.includes('unknown') && t.includes('9.9'))).toBe(true);
    expect(logs.some((t) => t.includes('not part of this run') && t.includes('1.1'))).toBe(true);
  });
});
