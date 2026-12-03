import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { fakeSpawnClaude, resultLine } from '../fakes/fake-claude.js';
import { tempDir, writeTree } from '../core/helpers.js';

const BASE = 'http://127.0.0.1:4317';
const TASKS = '## 1. Setup\n- [ ] 1.1 First\n- [x] 1.3 Done one\n\n## 2. Build\n- [ ] 2.1 Second\n  - **After:** 1.1\n';

async function client(tasks = TASKS, hang = false) {
  const root = await tempDir('ralph-tasks-');
  await writeTree(root, { 'openspec/changes/demo/tasks.md': tasks, 'openspec/changes/demo/proposal.md': '# P' });
  const claude = fakeSpawnClaude({ lines: [resultLine(0.1)], hang });
  const app = createApp({ root, recordRecent: false, deps: { spawnClaude: claude.spawnClaude, exec: async () => ({ exitCode: 0, output: '' }) } });
  const send = (method: string, p: string, body?: unknown) =>
    app.request(`${BASE}${p}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const tasksMd = () => readFileSync(path.join(root, 'openspec/changes/demo/tasks.md'), 'utf8');
  return { root, send, tasksMd, claude };
}

describe('Task endpoints', () => {
  it('edits, adds and moves tasks', async () => {
    const { send, tasksMd } = await client();
    const patch = await send('PATCH', '/api/changes/demo/tasks/1.1', { title: 'Better title' });
    expect(patch.status).toBe(200);
    expect(((await patch.json()) as { task: { title: string } }).task.title).toBe('Better title');
    expect(tasksMd()).toContain('- [ ] 1.1 Better title');

    const add = await send('POST', '/api/changes/demo/tasks', { title: 'New task', section: '2' });
    expect(add.status).toBe(201);
    expect(((await add.json()) as { task: { id: string } }).task.id).toBe('2.2');

    const move = await send('POST', '/api/changes/demo/tasks/2.2/move', { direction: 'up' });
    expect(move.status).toBe(200);
    expect(((await move.json()) as { warnings: string[] }).warnings).toEqual([]);
    expect(tasksMd().indexOf('2.2 New task')).toBeLessThan(tasksMd().indexOf('2.1 Second'));
  });

  it('Edit refused while running', async () => {
    const { send, tasksMd, claude } = await client(TASKS, true);
    await send('POST', '/api/runs', { change: 'demo', taskIds: ['1.1'], mode: 'single' });
    await vi.waitFor(() => expect(claude.calls).toHaveLength(1), { timeout: 15_000, interval: 20 });
    const before = tasksMd();
    expect((await send('PATCH', '/api/changes/demo/tasks/1.1', { title: 'x' })).status).toBe(409);
    expect((await send('POST', '/api/changes/demo/tasks', { title: 'x' })).status).toBe(409);
    expect(tasksMd()).toBe(before);
    claude.calls[0]!.child.exit(0);
  });

  it('Delete warns about dependents', async () => {
    const { send, tasksMd } = await client();
    const res = await send('DELETE', '/api/changes/demo/tasks/1.1');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { warnings: string[] };
    expect(body.warnings.join(' ')).toContain('2.1');
    expect(tasksMd()).not.toContain('1.1 First');
  });

  it('refuses done tasks, bad input, unknown changes and tasks', async () => {
    const { send } = await client();
    expect((await send('DELETE', '/api/changes/demo/tasks/1.3')).status).toBe(400);
    expect((await send('PATCH', '/api/changes/demo/tasks/1.1', {})).status).toBe(400);
    expect((await send('PATCH', '/api/changes/demo/tasks/1.1', { title: '  ' })).status).toBe(400);
    expect((await send('POST', '/api/changes/demo/tasks/1.1/move', { direction: 'sideways' })).status).toBe(400);
    expect((await send('POST', '/api/changes/demo/tasks/1.1/move', { direction: 'up' })).status).toBe(400);
    expect((await send('PATCH', '/api/changes/demo/tasks/9.9', { title: 'x' })).status).toBe(404);
    expect((await send('PATCH', '/api/changes/nope/tasks/1.1', { title: 'x' })).status).toBe(404);
  });

  it('refuses deleting a task that is in a pending review', async () => {
    const { root, send } = await client();
    await writeTree(root, {
      '.ralph/reviews/s1.json': JSON.stringify({ id: 's1', branch: 'ralph/s1', baseBranch: 'main', baseCommit: 'abc', status: 'pending', createdAt: 'x', tasks: [{ taskId: '1.1', title: 'First', change: 'demo', commit: 'def', decision: 'pending' }] }),
    });
    const res = await send('DELETE', '/api/changes/demo/tasks/1.1');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('review');
  });
});
