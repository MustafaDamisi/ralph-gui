import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { RunnerDeps } from '../../src/core/runner.js';
import { createApp } from '../../src/server/app.js';
import { fakeSpawnClaude, resultLine, type Script } from '../fakes/fake-claude.js';
import { git, gitAvailable, initRepo, isolateGitConfig } from '../core/git-helpers.js';
import { writeTree } from '../core/helpers.js';

const BASE = 'http://127.0.0.1:4317';
const TASKS = '## 1. S\n- [ ] 1.1 First\n- [ ] 1.2 Second\n';

interface SessionJson {
  id: string;
  status: string;
  tasks: Array<{ taskId: string; decision: string; files: Array<{ path: string }> }>;
}

/** Git repo + app whose fake Claude writes `edits[n]` on its n-th spawn (or hangs when `hang`). */
async function setup(edits: Array<Record<string, string>>, opts: { hang?: boolean } = {}) {
  const root = await initRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'openspec/changes/demo/tasks.md': TASKS });
  let n = 0;
  const claude = fakeSpawnClaude((): Script => {
    const files = edits[n++] ?? {};
    return opts.hang ? { hang: true } : { lines: [resultLine(0.1)], onSpawn: (_a, cwd) => writeTree(cwd, files) };
  });
  const deps: Partial<RunnerDeps> = {
    spawnClaude: claude.spawnClaude,
    exec: async () => ({ exitCode: 0, output: 'ok' }),
    kill: (child) => (child as unknown as { exit(code: number): void }).exit(1),
  };
  const app = createApp({ root, deps });
  const req = (p: string, init?: RequestInit) => app.request(`${BASE}${p}`, init);
  const post = (p: string, body?: unknown) =>
    req(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const runToEnd = async (body: unknown): Promise<string> => {
    const res = await post('/api/runs', body);
    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as { runId: string };
    await (await req(`/api/runs/${runId}/events`)).text();
    return runId;
  };
  return { root, app, req, post, runToEnd, claude };
}

describe.skipIf(!gitAvailable)('Review endpoints', () => {
  beforeAll(isolateGitConfig);

  it('happy path: workspace shows the pending review; accept both; merge', async () => {
    const { req, post, runToEnd, root } = await setup([{ 'a.txt': 'A\n' }, { 'b.txt': 'B\n' }]);
    const id = await runToEnd({ change: 'demo', taskIds: ['1.1', '1.2'], mode: 'single' });

    const ws = (await (await req('/api/workspace')).json()) as { isolation: string; pendingReview: { id: string; baseBranch: string } };
    expect(ws.isolation).toBe('branch');
    expect(ws.pendingReview).toEqual({ id, branch: `ralph/${id}`, baseBranch: 'main' });

    const list = (await (await req('/api/reviews')).json()) as SessionJson[];
    expect(list.map((s) => s.id)).toEqual([id]);
    const session = (await (await req(`/api/reviews/${id}`)).json()) as SessionJson;
    expect(session.tasks.map((t) => t.taskId)).toEqual(['1.1', '1.2']);
    expect(session.tasks[0]!.files.map((f) => f.path)).toContain('a.txt');
    const diff = (await (await req(`/api/reviews/${id}/tasks/1.1/diff`)).json()) as { text: string };
    expect(diff.text).toContain('+A');

    expect((await post(`/api/reviews/${id}/tasks/1.1/accept`)).status).toBe(200);
    const afterAccept = (await (await post(`/api/reviews/${id}/tasks/1.2/accept`)).json()) as SessionJson;
    expect(afterAccept.tasks.map((t) => t.decision)).toEqual(['accepted', 'accepted']);
    const merged = await post(`/api/reviews/${id}/merge`);
    expect(merged.status).toBe(200);
    expect(((await merged.json()) as SessionJson).status).toBe('merged');
    expect(git(root, 'branch', '--show-current')).toBe('main');
    expect(((await (await req('/api/workspace')).json()) as { pendingReview: unknown }).pendingReview).toBeNull();
    expect((await post(`/api/reviews/${id}/discard`)).status).toBe(400);
  });

  it('Dirty tree rejected', async () => {
    const { post, root } = await setup([]);
    await writeTree(root, { 'a.txt': 'local edit\n' });
    const res = await post('/api/runs', { change: 'demo', taskIds: ['1.1'], mode: 'single' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('commit or stash');
  });

  it('Unknown task and unknown session', async () => {
    const { post, req, runToEnd } = await setup([{ 'a.txt': 'A\n' }]);
    const id = await runToEnd({ change: 'demo', taskIds: ['1.1'], mode: 'single' });
    expect((await post(`/api/reviews/${id}/tasks/9.9/accept`)).status).toBe(404);
    expect((await req('/api/reviews/nope')).status).toBe(404);
    expect((await post(`/api/reviews/${id}/tasks/1.1/retry`, { note: '', mode: 'loop' })).status).toBe(400);
  });

  it('Conflict reported', async () => {
    const { post, runToEnd } = await setup([{ 'a.txt': 'A\n' }, { 'a.txt': 'AA\n' }]);
    const id = await runToEnd({ change: 'demo', taskIds: ['1.1', '1.2'], mode: 'single' });
    const res = await post(`/api/reviews/${id}/tasks/1.1/reject`);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ conflict: true });
  });

  it('retry starts a run with the reviewer note', async () => {
    const { post, req, runToEnd, claude } = await setup([{ 'a.txt': 'A\n' }, { 'a.txt': 'A2\n' }]);
    const id = await runToEnd({ change: 'demo', taskIds: ['1.1'], mode: 'single' });
    const res = await post(`/api/reviews/${id}/tasks/1.1/retry`, { note: 'use a Map', mode: 'loop' });
    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as { runId: string };
    await (await req(`/api/runs/${runId}/events`)).text();
    expect(claude.calls[1]!.args[1]).toContain('use a Map');
    const session = (await (await req(`/api/reviews/${id}`)).json()) as SessionJson;
    expect(session.tasks[0]!.decision).toBe('pending');
  });
});

describe.skipIf(!gitAvailable)('Busy while running', () => {
  beforeAll(isolateGitConfig);

  it('review actions return 409 during an active run', async () => {
    const { post, app, claude, root } = await setup([], { hang: true });
    const first = await post('/api/runs', { change: 'demo', taskIds: ['1.1'], mode: 'single' });
    const { runId } = (await first.json()) as { runId: string };
    const GIT_WAIT = { timeout: 15_000, interval: 50 }; // real git work happens before Claude is spawned
    await vi.waitFor(() => expect(claude.calls).toHaveLength(1), GIT_WAIT);
    expect((await post(`/api/reviews/${runId}/merge`)).status).toBe(409);
    expect((await post(`/api/reviews/${runId}/tasks/1.1/accept`)).status).toBe(409);
    await post(`/api/runs/${runId}/stop`);
    await vi.waitFor(() => expect(app.state.activeRun).toBeUndefined(), GIT_WAIT);
    expect(git(root, 'status', '--porcelain', '--', '.', ':(exclude).ralph')).toBe('');
  });
});
