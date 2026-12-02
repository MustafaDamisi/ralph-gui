import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { mergeConfig, type RalphConfig } from '../../src/core/config.js';
import type { RunEvent } from '../../src/core/events.js';
import { pendingSessionForBranch, saveSession, newSession } from '../../src/core/review.js';
import { createRunner, type RunnerDeps } from '../../src/core/runner.js';
import type { ExecFn } from '../../src/core/validators.js';
import { fakeSpawnClaude, resultLine, type Script } from '../fakes/fake-claude.js';
import { git, gitAvailable, initRepo, isolateGitConfig, status } from './git-helpers.js';
import { tempDir, writeTree } from './helpers.js';

const TASKS = '## 1. S\n- [ ] 1.1 First\n- [ ] 1.2 Second\n';
const BASE_FILES = {
  '.gitignore': 'node_modules/\n',
  'src/a.ts': 'export const a = 1;\n',
  'openspec/changes/demo/tasks.md': TASKS,
  'openspec/changes/demo/proposal.md': '# Demo',
};

function config(overrides: Record<string, unknown> = {}): RalphConfig {
  return mergeConfig({ validators: [{ id: 'test', command: 'npm run test' }], ...overrides }, []);
}

const passing: ExecFn = async () => ({ exitCode: 0, output: 'ok' });
const failing: ExecFn = async () => ({ exitCode: 1, output: 'FAIL' });

/** A fake Claude that edits files (relative paths → content) on each spawn. */
function editing(files: (call: number) => Record<string, string>): { deps: Partial<RunnerDeps>; calls: () => number } {
  let n = 0;
  const { spawnClaude, calls } = fakeSpawnClaude((): Script => {
    const call = n++;
    return { lines: [resultLine(0.1)], onSpawn: (_args, cwd) => writeTree(cwd, files(call)) };
  });
  return { deps: { spawnClaude }, calls: () => calls.length };
}

function finished(events: readonly RunEvent[]): RunEvent | undefined {
  return events.find((e) => e.type === 'run_finished');
}

describe.skipIf(!gitAvailable)('Branch isolation', () => {
  beforeAll(isolateGitConfig);

  it('Dirty tree refused: nothing changed, no branch', async () => {
    const root = await initRepo(BASE_FILES);
    await writeTree(root, { 'src/a.ts': 'export const a = 2; // local edit\n' });
    const claude = editing(() => ({ 'src/b.ts': 'x' }));
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { ...claude.deps, exec: passing } });
    expect(await run.start()).toBe('error');
    expect(finished(run.events)).toMatchObject({ error: expect.stringContaining('commit or stash') });
    expect(run.events[0]!.type).toBe('run_started');
    expect(git(root, 'branch', '--list', 'ralph/*')).toBe('');
    expect(await readFile(path.join(root, 'src/a.ts'), 'utf8')).toBe('export const a = 2; // local edit\n');
    expect(claude.calls()).toBe(0);
  });

  it('Run logs don\'t count as dirty', async () => {
    const root = await initRepo(BASE_FILES);
    await writeTree(root, { '.ralph/runs/old.jsonl': '{}\n' });
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { ...editing(() => ({})).deps, exec: passing } });
    expect(await run.start()).toBe('completed');
  });

  it('Fresh plan is allowed and committed first as ralph: plan <change>', async () => {
    const root = await initRepo({ '.gitignore': 'node_modules/\n', 'src/a.ts': 'a\n' });
    await writeTree(root, { 'openspec/changes/demo/tasks.md': TASKS, 'openspec/changes/demo/proposal.md': '# p' });
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { ...editing(() => ({ 'src/a.ts': 'b\n' })).deps, exec: passing } });
    expect(await run.start()).toBe('completed');
    const subjects = git(root, 'log', '--format=%s', 'main..HEAD').split('\n').reverse();
    expect(subjects).toEqual(['ralph: plan demo', 'ralph: 1.1 First']);
    const planFiles = git(root, 'show', '--name-only', '--format=', 'HEAD~1').split('\n');
    expect(planFiles.every((f) => f.startsWith('openspec/changes/demo/'))).toBe(true);
  });

  it('Branch created from main, recorded in the session', async () => {
    const root = await initRepo(BASE_FILES);
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { ...editing(() => ({ 'src/a.ts': 'changed\n' })).deps, exec: passing } });
    await run.start();
    expect(git(root, 'branch', '--show-current')).toBe(`ralph/${run.id}`);
    expect(run.reviewSession).toMatchObject({ id: run.id, baseBranch: 'main', status: 'pending' });
    expect(run.events[0]).toMatchObject({ type: 'run_started', isolation: 'branch', sessionId: run.id, branch: `ralph/${run.id}` });
  });

  it('Continue a pending session: no new branch, tasks added to it', async () => {
    const root = await initRepo(BASE_FILES);
    const first = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { ...editing(() => ({ 'src/a.ts': 'one\n' })).deps, exec: passing } });
    await first.start();
    const second = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.2'], mode: 'single', deps: { ...editing(() => ({ 'src/b.ts': 'two\n' })).deps, exec: passing } });
    await second.start();
    expect(git(root, 'branch', '--list', 'ralph/*').split('\n')).toHaveLength(1);
    expect(git(root, 'branch', '--show-current')).toBe(`ralph/${first.id}`);
    const session = await pendingSessionForBranch(root, `ralph/${first.id}`);
    expect(session?.tasks.map((t) => t.taskId)).toEqual(['1.1', '1.2']);
  });

  it('Task commit: one commit with the change and the tick, nothing from .ralph', async () => {
    const root = await initRepo(BASE_FILES);
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { ...editing(() => ({ 'src/a.ts': 'changed\n' })).deps, exec: passing } });
    await run.start();
    expect(git(root, 'log', '-1', '--format=%s')).toBe('ralph: 1.1 First');
    expect(git(root, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual(['openspec/changes/demo/tasks.md', 'src/a.ts']);
    expect(git(root, 'ls-files', '.ralph')).toBe('');
    expect(git(root, 'rev-list', '--count', 'main..HEAD')).toBe('1');
    const fin = run.events.find((e) => e.type === 'task_finished');
    expect(fin).toMatchObject({ status: 'done', commit: git(root, 'rev-parse', 'HEAD') });
    expect(status(root)).toBe('');
  });

  it('Blocked task leaves no trace', async () => {
    const root = await initRepo(BASE_FILES);
    const run = createRunner({
      root,
      config: config({ maxAttemptsPerTask: 1 }),
      change: 'demo',
      taskIds: ['1.1'],
      mode: 'loop',
      deps: { ...editing(() => ({ 'src/a.ts': 'broken\n', 'src/new.ts': 'new\n' })).deps, exec: failing },
    });
    expect(await run.start()).toBe('blocked');
    expect(await readFile(path.join(root, 'src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(existsSync(path.join(root, 'src/new.ts'))).toBe(false);
    expect(status(root)).toBe('');
  });

  it('Ignored files survive rollback', async () => {
    const root = await initRepo(BASE_FILES);
    await writeTree(root, { 'node_modules/x.js': 'dep' });
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { ...editing(() => ({ 'src/a.ts': 'bad\n' })).deps, exec: failing } });
    expect(await run.start()).toBe('failed');
    expect(await readFile(path.join(root, 'node_modules/x.js'), 'utf8')).toBe('dep');
    expect(await readFile(path.join(root, 'src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
  });

  it('failed task is rolled back but earlier passing task is kept', async () => {
    const root = await initRepo(BASE_FILES);
    const claude = editing((n) => (n === 0 ? { 'src/a.ts': 'good\n' } : { 'src/a.ts': 'bad\n' }));
    let n = 0;
    const exec: ExecFn = async () => (n++ === 0 ? { exitCode: 0, output: '' } : { exitCode: 1, output: 'FAIL' });
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1', '1.2'], mode: 'single', deps: { ...claude.deps, exec } });
    expect(await run.start()).toBe('failed');
    expect(await readFile(path.join(root, 'src/a.ts'), 'utf8')).toBe('good\n');
    expect(await readFile(path.join(root, 'openspec/changes/demo/tasks.md'), 'utf8')).toContain('- [x] 1.1');
    expect(status(root)).toBe('');
  });

  it('Ignored in branch mode: checkpointCommits false still commits each task', async () => {
    const root = await initRepo(BASE_FILES);
    const run = createRunner({
      root,
      config: config({ checkpointCommits: false }),
      change: 'demo',
      taskIds: ['1.1'],
      mode: 'single',
      deps: { ...editing(() => ({ 'src/a.ts': 'x\n' })).deps, exec: passing },
    });
    await run.start();
    expect(git(root, 'rev-list', '--count', 'main..HEAD')).toBe('1');
  });

  it('refuses detached HEAD and repos without commits', async () => {
    const root = await initRepo(BASE_FILES);
    git(root, 'checkout', '-q', '--detach');
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { ...editing(() => ({})).deps, exec: passing } });
    expect(await run.start()).toBe('error');
    expect(finished(run.events)).toMatchObject({ error: expect.stringContaining('detached') });

    const empty = await tempDir('ralph-empty-');
    git(empty, 'init', '-q', '-b', 'main');
    await writeTree(empty, { 'openspec/changes/demo/tasks.md': TASKS });
    const run2 = createRunner({ root: empty, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { ...editing(() => ({})).deps, exec: passing } });
    expect(await run2.start()).toBe('error');
    expect(finished(run2.events)).toMatchObject({ error: expect.stringContaining('no commits') });
  });

  it('does not reuse a session for an unrelated branch', async () => {
    const root = await initRepo(BASE_FILES);
    await saveSession(root, newSession('other', 'main', 'x'));
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { ...editing(() => ({})).deps, exec: passing } });
    await run.start();
    expect(run.reviewSession?.id).toBe(run.id);
  });
});

describe('No-isolation fallback', () => {
  it('Not a git repo: runs in place with a warning', async () => {
    const root = await tempDir('ralph-nogit-');
    await writeTree(root, BASE_FILES);
    const run = createRunner({ root, config: config(), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { ...editing(() => ({ 'src/a.ts': 'in place\n' })).deps, exec: passing } });
    expect(await run.start()).toBe('completed');
    const started = run.events[0]!;
    expect(started).toMatchObject({ type: 'run_started', isolation: 'none' });
    expect(started.type === 'run_started' && started.warning).toBeTruthy();
    expect(await readFile(path.join(root, 'src/a.ts'), 'utf8')).toBe('in place\n');
  });

  it.skipIf(!gitAvailable)('isolation "none" in a git repo edits in place without a branch', async () => {
    isolateGitConfig();
    const root = await initRepo(BASE_FILES);
    const run = createRunner({ root, config: config({ isolation: 'none' }), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { ...editing(() => ({ 'src/a.ts': 'x\n' })).deps, exec: passing } });
    await run.start();
    expect(git(root, 'branch', '--show-current')).toBe('main');
    expect(status(root)).not.toBe('');
  });
});
