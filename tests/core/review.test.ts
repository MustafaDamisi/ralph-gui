import { describe, expect, it } from 'vitest';
import { loadSession, loadSessions, newSession, pendingSessionForBranch, saveSession, upsertTask } from '../../src/core/review.js';
import { tempDir } from './helpers.js';

describe('Review session store', () => {
  it('round trips and lists newest first', async () => {
    const root = await tempDir('ralph-review-');
    const older = newSession('s1', 'main', 'aaa', new Date('2026-01-01T00:00:00Z'));
    const newer = newSession('s2', 'main', 'bbb', new Date('2026-02-01T00:00:00Z'));
    await saveSession(root, older);
    await saveSession(root, newer);
    expect(await loadSession(root, 's1')).toEqual(older);
    expect((await loadSessions(root)).map((s) => s.id)).toEqual(['s2', 's1']);
    expect(older.branch).toBe('ralph/s1');
  });

  it('upsertTask appends, and a retried task replaces its entry with decision pending', () => {
    let s = newSession('s1', 'main', 'aaa');
    s = upsertTask(s, { taskId: '1.1', title: 'A', change: 'c', commit: 'c1' });
    s = upsertTask(s, { taskId: '1.2', title: 'B', change: 'c', commit: 'c2' });
    s = { ...s, tasks: s.tasks.map((t) => (t.taskId === '1.1' ? { ...t, decision: 'rejected' as const, revertCommit: 'r1' } : t)) };
    s = upsertTask(s, { taskId: '1.1', title: 'A', change: 'c', commit: 'c3' });
    expect(s.tasks).toEqual([
      { taskId: '1.1', title: 'A', change: 'c', commit: 'c3', decision: 'pending' },
      { taskId: '1.2', title: 'B', change: 'c', commit: 'c2', decision: 'pending' },
    ]);
  });

  it('Persisted across restart: a fresh load sees the pending session for its branch', async () => {
    const root = await tempDir('ralph-review-');
    let s = newSession('s1', 'main', 'aaa');
    s = upsertTask(s, { taskId: '1.1', title: 'A', change: 'c', commit: 'c1' });
    s = upsertTask(s, { taskId: '1.2', title: 'B', change: 'c', commit: 'c2' });
    await saveSession(root, s);
    const found = await pendingSessionForBranch(root, 'ralph/s1');
    expect(found?.tasks.map((t) => [t.taskId, t.commit, t.decision])).toEqual([
      ['1.1', 'c1', 'pending'],
      ['1.2', 'c2', 'pending'],
    ]);
    expect(await pendingSessionForBranch(root, 'main')).toBeUndefined();
    await saveSession(root, { ...s, status: 'merged' });
    expect(await pendingSessionForBranch(root, 'ralph/s1')).toBeUndefined();
  });

  it('rejects unknown or unsafe ids', async () => {
    const root = await tempDir('ralph-review-');
    await expect(loadSession(root, 'nope')).rejects.toThrow(/not found/);
    await expect(loadSession(root, '../x')).rejects.toThrow(/not found/);
  });
});
