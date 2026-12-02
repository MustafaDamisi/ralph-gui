import { beforeAll, describe, expect, it } from 'vitest';
import { createGit } from '../../src/core/git.js';
import { buildOverview } from '../../src/core/overview.js';
import { git, gitAvailable, initRepo, isolateGitConfig } from './git-helpers.js';
import { tempDir, writeTree } from './helpers.js';

const TASKS = '- [x] 1.1 A\n- [ ] 1.2 B\n- [ ] 1.3 C\n';

describe.skipIf(!gitAvailable)('Git read helpers', () => {
  beforeAll(isolateGitConfig);

  it('lastCommits returns newest first with subject, author and ISO date', async () => {
    const root = await initRepo({ 'a.txt': 'a' });
    await writeTree(root, { 'a.txt': 'b' });
    git(root, 'commit', '-qam', 'second: with | pipes');
    const commits = await createGit(root).lastCommits(5);
    expect(commits.map((c) => c.subject)).toEqual(['second: with | pipes', 'base']);
    expect(commits[0]!.hash).toMatch(/^[0-9a-f]{40}$/);
    expect(commits[0]!.author).toBe('Test');
    expect(Number.isNaN(Date.parse(commits[0]!.date))).toBe(false);
  });

  it('upstream is undefined without one', async () => {
    const root = await initRepo({ 'a.txt': 'a' });
    expect(await createGit(root).upstream()).toBeUndefined();
  });
});

describe.skipIf(!gitAvailable)('Project overview', () => {
  beforeAll(isolateGitConfig);

  it('Git repo overview (read-only)', async () => {
    const root = await initRepo({ 'a.txt': 'a\n', 'openspec/changes/demo/tasks.md': TASKS });
    for (let i = 2; i <= 6; i++) {
      await writeTree(root, { 'a.txt': `v${i}\n` });
      git(root, 'commit', '-qam', `commit ${i}`);
    }
    await writeTree(root, { 'a.txt': 'dirty\n', 'new.txt': 'x', '.ralph/runs/r.jsonl': '{}\n' });
    const before = git(root, 'status', '--porcelain');
    const o = await buildOverview(root);
    expect(o.git).toMatchObject({ branch: 'main', detached: false, uncommitted: 2, upstream: null, ahead: null, behind: null });
    expect(o.git!.lastCommits.map((c) => c.subject)).toEqual(['commit 6', 'commit 5', 'commit 4', 'commit 3', 'commit 2']);
    expect(o.changes).toEqual([{ name: 'demo', done: 1, total: 3 }]);
    expect(o.pendingReview).toBeNull();
    expect(git(root, 'status', '--porcelain')).toBe(before);
  });

  it('Ahead and behind from local refs', async () => {
    const root = await initRepo({ 'a.txt': 'a\n' });
    // origin/main = base + one commit main does not have
    git(root, 'checkout', '-q', '-b', 'tmp');
    await writeTree(root, { 'b.txt': 'remote\n' });
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'remote only');
    // A remote that is never fetched: only the local tracking ref matters.
    git(root, 'remote', 'add', 'origin', 'nonexistent-remote');
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(root, 'checkout', '-q', 'main');
    git(root, 'branch', '-q', '-D', 'tmp');
    git(root, 'branch', '-q', '--set-upstream-to=origin/main');
    for (const n of [1, 2]) {
      await writeTree(root, { 'a.txt': `local ${n}\n` });
      git(root, 'commit', '-qam', `local ${n}`);
    }
    const o = await buildOverview(root);
    expect(o.git).toMatchObject({ upstream: 'origin/main', ahead: 2, behind: 1 });
  });

  it('detached HEAD is reported', async () => {
    const root = await initRepo({ 'a.txt': 'a\n' });
    git(root, 'checkout', '-q', '--detach');
    const o = await buildOverview(root);
    expect(o.git).toMatchObject({ detached: true });
    expect(o.git!.branch).toBeUndefined();
  });
});

describe('Project overview without git', () => {
  it('Not a git repo: git is null, the rest is filled', async () => {
    const root = await tempDir('ralph-overview-');
    await writeTree(root, {
      'openspec/changes/demo/tasks.md': TASKS,
      '.ralph/runs/r1.jsonl': `${JSON.stringify({ type: 'run_started', kind: 'validate', runId: 'r1', seq: 0, ts: '2026-12-01T10:00:00.000Z' })}\n`,
    });
    const o = await buildOverview(root);
    expect(o.git).toBeNull();
    expect(o.changes).toEqual([{ name: 'demo', done: 1, total: 3 }]);
    expect(o.recentRuns.map((r) => r.id)).toEqual(['r1']);
  });
});
