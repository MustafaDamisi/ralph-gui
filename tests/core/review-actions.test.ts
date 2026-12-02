import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { mergeConfig } from '../../src/core/config.js';
import { GitConflictError } from '../../src/core/git.js';
import {
  acceptTask,
  discardSession,
  loadSession,
  mergeSession,
  prepareRetry,
  rejectTask,
  sessionWithFiles,
  taskDiff,
} from '../../src/core/review.js';
import { createRunner } from '../../src/core/runner.js';
import { fakeSpawnClaude, resultLine } from '../fakes/fake-claude.js';
import { git, gitAvailable, initRepo, isolateGitConfig, status } from './git-helpers.js';
import { writeTree } from './helpers.js';

const TASKS = '## 1. S\n- [ ] 1.1 First\n- [ ] 1.2 Second\n';
const config = mergeConfig({ validators: [{ id: 'test', command: 't' }] }, []);

/** Runs tasks 1.1 and 1.2 on a run branch; `edits[i]` is what the fake Claude writes on call i. */
async function sessionRepo(edits: Array<Record<string, string>>) {
  const root = await initRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'openspec/changes/demo/tasks.md': TASKS });
  const prompts: string[] = [];
  let n = 0;
  const { spawnClaude } = fakeSpawnClaude(() => {
    const files = edits[n++] ?? {};
    return {
      lines: [resultLine(0.1)],
      onSpawn: async (args, cwd) => {
        prompts.push(args[1]!);
        await writeTree(cwd, files);
      },
    };
  });
  const deps = { spawnClaude, exec: async () => ({ exitCode: 0, output: '' }) };
  const run = createRunner({ root, config, change: 'demo', taskIds: ['1.1', '1.2'], mode: 'single', deps });
  await run.start();
  return { root, id: run.id, deps, prompts };
}

const read = (root: string, f: string) => readFile(path.join(root, f), 'utf8');

describe.skipIf(!gitAvailable)('Review actions', () => {
  beforeAll(isolateGitConfig);

  it('lists files and diffs per task', async () => {
    const { root, id } = await sessionRepo([{ 'a.txt': 'A\n' }, { 'b.txt': 'B\n' }]);
    const s = await sessionWithFiles({ root }, await loadSession(root, id));
    expect(s.tasks[0]!.files.map((f) => f.path).sort()).toEqual(['a.txt', 'openspec/changes/demo/tasks.md']);
    expect(await taskDiff({ root }, s, '1.1')).toContain('+A');
  });

  it('Reject reverts only that task', async () => {
    const { root, id } = await sessionRepo([{ 'a.txt': 'A\n' }, { 'b.txt': 'B\n' }]);
    const s = await rejectTask({ root }, id, '1.1');
    expect(await read(root, 'a.txt')).toBe('a\n');
    expect(await read(root, 'b.txt')).toBe('B\n');
    const tasks = await read(root, 'openspec/changes/demo/tasks.md');
    expect(tasks).toContain('- [ ] 1.1');
    expect(tasks).toContain('- [x] 1.2');
    expect(s.tasks[0]).toMatchObject({ decision: 'rejected', revertCommit: git(root, 'rev-parse', 'HEAD') });
  });

  it('Reject conflict: branch and session unchanged', async () => {
    const { root, id } = await sessionRepo([{ 'a.txt': 'A\n' }, { 'a.txt': 'AA\n' }]);
    const head = git(root, 'rev-parse', 'HEAD');
    const err = await rejectTask({ root }, id, '1.1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitConflictError);
    expect((err as Error).message).toContain('1.1');
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
    expect(status(root)).toBe('');
    expect((await loadSession(root, id)).tasks[0]!.decision).toBe('pending');
  });

  it('Merge blocked by pending tasks', async () => {
    const { root, id } = await sessionRepo([{ 'a.txt': 'A\n' }, { 'b.txt': 'B\n' }]);
    await acceptTask({ root }, id, '1.1');
    const head = git(root, 'rev-parse', 'HEAD');
    await expect(mergeSession({ root }, id)).rejects.toThrow(/1\.2/);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(root, 'branch', '--show-current')).toBe(`ralph/${id}`);
  });

  it('Merge: accepted kept, rejected left out, branch deleted', async () => {
    const { root, id } = await sessionRepo([{ 'a.txt': 'A\n' }, { 'b.txt': 'B\n' }]);
    await acceptTask({ root }, id, '1.1');
    await rejectTask({ root }, id, '1.2');
    const s = await mergeSession({ root }, id);
    expect(s.status).toBe('merged');
    expect(git(root, 'branch', '--show-current')).toBe('main');
    expect(await read(root, 'a.txt')).toBe('A\n');
    expect(await read(root, 'b.txt')).toBe('b\n');
    expect(git(root, 'branch', '--list', `ralph/${id}`)).toBe('');
    expect(git(root, 'log', '-1', '--format=%s')).toBe(`ralph: merge ${id} (demo)`);
    await expect(acceptTask({ root }, id, '1.1')).rejects.toThrow(/already merged/);
  });

  it('Discard: back to baseCommit, branch deleted', async () => {
    const { root, id } = await sessionRepo([{ 'a.txt': 'A\n' }, { 'b.txt': 'B\n' }]);
    const session = await loadSession(root, id);
    const s = await discardSession({ root }, id);
    expect(s.status).toBe('discarded');
    expect(git(root, 'branch', '--show-current')).toBe('main');
    expect(git(root, 'rev-parse', 'HEAD')).toBe(session.baseCommit);
    expect(git(root, 'branch', '--list', `ralph/${id}`)).toBe('');
  });

  it('Retry with note: note reaches Claude, task gets a new pending commit', async () => {
    const { root, id, deps, prompts } = await sessionRepo([{ 'a.txt': 'A\n' }, { 'b.txt': 'B\n' }, { 'b.txt': 'B2\n' }]);
    const oldCommit = (await loadSession(root, id)).tasks[1]!.commit;
    const plan = await prepareRetry({ root }, id, '1.2', 'use a Map instead of an object', 'single');
    expect(plan).toMatchObject({ change: 'demo', taskIds: ['1.2'], mode: 'single' });
    const retry = createRunner({ root, config, change: plan.change, taskIds: plan.taskIds, mode: plan.mode, reviewerNote: plan.reviewerNote, deps });
    expect(await retry.start()).toBe('completed');
    expect(prompts[2]).toContain('## Reviewer note');
    expect(prompts[2]).toContain('use a Map instead of an object');
    const task = (await loadSession(root, id)).tasks.find((t) => t.taskId === '1.2')!;
    expect(task.decision).toBe('pending');
    expect(task.commit).not.toBe(oldCommit);
    expect(await read(root, 'b.txt')).toBe('B2\n');
    expect(git(root, 'branch', '--show-current')).toBe(`ralph/${id}`);
  });
});
