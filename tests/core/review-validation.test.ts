/**
 * Acceptance checks added during /ralphy-validate for requirement text that the first
 * round of tests did not prove directly.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { mergeConfig } from '../../src/core/config.js';
import { GitConflictError } from '../../src/core/git.js';
import { acceptTask, loadSession, mergeSession } from '../../src/core/review.js';
import { createRunner } from '../../src/core/runner.js';
import { createApp } from '../../src/server/app.js';
import { fakeSpawnClaude, resultLine } from '../fakes/fake-claude.js';
import { git, gitAvailable, initRepo, isolateGitConfig, status } from './git-helpers.js';
import { writeTree } from './helpers.js';

const TASKS = '## 1. S\n- [ ] 1.1 First\n- [ ] 1.2 Second\n';
const config = mergeConfig({ validators: [{ id: 'test', command: 't' }] }, []);
const passing = async () => ({ exitCode: 0, output: '' });
/** Real git work (preconditions, branch creation) runs before Claude is spawned; allow for a busy machine. */
const GIT_WAIT = { timeout: 15_000, interval: 50 };

describe.skipIf(!gitAvailable)('Validation: review and isolation', () => {
  beforeAll(isolateGitConfig);

  it('Rollback of a stopped task: edits made before Stop are discarded', async () => {
    const root = await initRepo({ 'a.txt': 'a\n', 'openspec/changes/demo/tasks.md': TASKS });
    const { spawnClaude, calls } = fakeSpawnClaude({
      hang: true,
      onSpawn: (_a, cwd) => writeTree(cwd, { 'a.txt': 'half done\n', 'new.txt': 'x' }),
    });
    const run = createRunner({ root, config, change: 'demo', taskIds: ['1.1'], mode: 'loop', deps: { spawnClaude, exec: passing, kill: () => undefined } });
    const done = run.start();
    await vi.waitFor(async () => {
      expect(calls).toHaveLength(1);
      expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('half done\n');
    }, GIT_WAIT);
    run.stop();
    expect(await done).toBe('stopped');
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('a\n');
    expect(status(root)).toBe('');
    expect(git(root, 'branch', '--show-current')).toBe(`ralph/${run.id}`);
  });

  it('Merge conflict: aborted, back on the run branch, session still pending', async () => {
    const root = await initRepo({ 'a.txt': 'a\n', 'openspec/changes/demo/tasks.md': TASKS });
    const { spawnClaude } = fakeSpawnClaude({ lines: [resultLine(0.1)], onSpawn: (_a, cwd) => writeTree(cwd, { 'a.txt': 'from ralph\n' }) });
    const run = createRunner({ root, config, change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { spawnClaude, exec: passing } });
    await run.start();
    await acceptTask({ root }, run.id, '1.1');
    // Meanwhile someone changes the same line on main.
    git(root, 'checkout', '-q', 'main');
    await writeTree(root, { 'a.txt': 'from main\n' });
    git(root, 'commit', '-qam', 'main edit');
    git(root, 'checkout', '-q', `ralph/${run.id}`);

    await expect(mergeSession({ root }, run.id)).rejects.toBeInstanceOf(GitConflictError);
    expect(git(root, 'branch', '--show-current')).toBe(`ralph/${run.id}`);
    expect(status(root)).toBe('');
    expect((await loadSession(root, run.id)).status).toBe('pending');
  });

  it('Persisted across restart (new app instance), and reads do not change git state', async () => {
    const root = await initRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'openspec/changes/demo/tasks.md': TASKS });
    let n = 0;
    const { spawnClaude } = fakeSpawnClaude(() => ({
      lines: [resultLine(0.1)],
      onSpawn: (_a, cwd) => writeTree(cwd, n++ === 0 ? { 'a.txt': 'A\n' } : { 'b.txt': 'B\n' }),
    }));
    const first = createApp({ root, deps: { spawnClaude, exec: passing } });
    const base = 'http://127.0.0.1:4317';
    const res = await first.request(`${base}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ change: 'demo', taskIds: ['1.1', '1.2'], mode: 'single' }),
    });
    const { runId } = (await res.json()) as { runId: string };
    await (await first.request(`${base}/api/runs/${runId}/events`)).text();

    // "Restart": a brand-new app for the same root.
    const second = createApp({ root });
    const before = { head: git(root, 'rev-parse', 'HEAD'), branch: git(root, 'branch', '--show-current'), status: status(root) };
    const ws = (await (await second.request(`${base}/api/workspace`)).json()) as { pendingReview: { id: string } };
    expect(ws.pendingReview.id).toBe(runId);
    const session = (await (await second.request(`${base}/api/reviews/${runId}`)).json()) as {
      tasks: Array<{ taskId: string; commit: string; decision: string }>;
    };
    expect(session.tasks.map((t) => [t.taskId, t.decision])).toEqual([
      ['1.1', 'pending'],
      ['1.2', 'pending'],
    ]);
    expect(session.tasks.every((t) => /^[0-9a-f]{40}$/.test(t.commit))).toBe(true);
    await second.request(`${base}/api/reviews`);
    await second.request(`${base}/api/reviews/${runId}/tasks/1.1/diff`);
    expect({ head: git(root, 'rev-parse', 'HEAD'), branch: git(root, 'branch', '--show-current'), status: status(root) }).toEqual(before);
  });
});
