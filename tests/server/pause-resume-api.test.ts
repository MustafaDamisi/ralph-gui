import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runLogPath } from '../../src/core/events.js';
import { readRunState, writeRunState, type RunState } from '../../src/core/run-state.js';
import { createApp } from '../../src/server/app.js';
import { fakeSpawnClaude, resultLine, type Script } from '../fakes/fake-claude.js';
import { gitAvailable, initRepo, isolateGitConfig } from '../core/git-helpers.js';
import { tempDir, writeTree } from '../core/helpers.js';

const BASE = 'http://127.0.0.1:4317';
const WAIT = { timeout: 15_000, interval: 20 };
const TASKS = '## 1. S\n- [ ] 1.1 A\n- [ ] 1.2 B\n';

beforeEach(async () => {
  process.env.RALPH_GUI_HOME = await tempDir('ralph-home-');
});

/** The first Claude call hangs until released; later calls finish at once. */
function client(root: string) {
  const claude = fakeSpawnClaude((call, args): Script => ({
    lines: [resultLine(0.1)],
    hang: call === 0,
    onSpawn: (_a, cwd) => writeTree(cwd, { [`f-${/## Task ([\d.]+)/.exec(args[1]!)?.[1]}-${call}.txt`]: 'x' }),
  }));
  const app = createApp({ root, recordRecent: false, deps: { spawnClaude: claude.spawnClaude, exec: async () => ({ exitCode: 0, output: '' }) } });
  const req = (p: string, init?: RequestInit) => app.request(`${BASE}${p}`, init);
  const post = (p: string, body: unknown = {}) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { app, req, post, claude };
}

function state(overrides: Partial<RunState>): RunState {
  return {
    runId: 'r1',
    kind: 'implement',
    status: 'paused',
    change: 'demo',
    taskIds: ['1.1'],
    mode: 'loop',
    agents: 1,
    configSnapshot: { runBudgetUsd: 5, maxAttemptsPerTask: 3, maxConflictRetries: 3, failFastValidators: true, validators: [], reviewer: 'off', allowedTools: ['Read'] },
    totalCostUsd: 1.2,
    taskStatus: {},
    attempts: {},
    conflicts: {},
    tasksHash: 'x',
    createdAt: '2026-12-03T10:00:00.000Z',
    updatedAt: '2026-12-03T10:00:00.000Z',
    ...overrides,
  };
}

describe.skipIf(!gitAvailable)('Pause and resume endpoints', () => {
  beforeAll(isolateGitConfig);

  it('Pause, then resume through the API', async () => {
    const root = await initRepo({ 'openspec/changes/demo/tasks.md': TASKS, 'openspec/changes/demo/proposal.md': '# P' });
    const { app, req, post, claude } = client(root);
    const start = await post('/api/runs', { change: 'demo', taskIds: ['1.1', '1.2'], mode: 'loop' });
    expect(start.status).toBe(202);
    const { runId } = (await start.json()) as { runId: string };
    await vi.waitFor(() => expect(claude.calls).toHaveLength(1), WAIT);

    const pause = await post(`/api/runs/${runId}/pause`);
    expect(pause.status).toBe(200);
    expect(await pause.json()).toEqual({ id: runId, status: 'pausing' });
    claude.calls[0]!.child.exit(0);
    const firstStream = await (await req(`/api/runs/${runId}/events`)).text();
    expect(firstStream).toContain('"type":"run_paused"');
    expect(app.state.activeRun).toBeUndefined();

    const resumable = (await (await req('/api/runs/resumable')).json()) as Array<{ runId: string; status: string; unfinished: Array<{ taskId: string }> }>;
    expect(resumable).toEqual([expect.objectContaining({ runId, status: 'paused', unfinished: [{ taskId: '1.2', attemptsLeft: 3 }] })]);
    expect(((await (await req(`/api/runs/${runId}/state`)).json()) as RunState).taskStatus).toEqual({ '1.1': 'done' });

    const resume = await post(`/api/runs/${runId}/resume`);
    expect(resume.status).toBe(202);
    expect(await resume.json()).toEqual({ runId });
    const secondStream = await (await req(`/api/runs/${runId}/events`)).text();
    expect(secondStream).toContain('"type":"run_resumed"');
    expect(secondStream.trim().split('\n').filter((l) => l.startsWith('data:')).at(-1)).toContain('"type":"run_finished"');
    expect(claude.calls).toHaveLength(2);
    expect(((await (await req('/api/runs/resumable')).json()) as unknown[]).length).toBe(0);
  });

  it('Error cases', async () => {
    const root = await initRepo({ 'openspec/changes/demo/tasks.md': TASKS, 'openspec/changes/demo/proposal.md': '# P' });
    const { post, claude } = client(root);
    const validate = (await (await post('/api/validate')).json()) as { runId: string };
    expect((await post(`/api/runs/${validate.runId}/pause`)).status).toBe(400);
    expect((await post('/api/runs/nope/pause')).status).toBe(404);
    expect((await post('/api/runs/nope/resume')).status).toBe(404);

    writeRunState(root, state({ runId: 'old' }));
    await post('/api/runs', { change: 'demo', taskIds: ['1.1'], mode: 'loop' });
    await vi.waitFor(() => expect(claude.calls).toHaveLength(1), WAIT);
    expect((await post('/api/runs/old/resume')).status).toBe(409);
    claude.calls[0]!.child.exit(0);
  });

  it('refuses resume with the precondition message, and a corrupt state with 400', async () => {
    const root = await initRepo({ 'openspec/changes/demo/tasks.md': TASKS, 'openspec/changes/demo/proposal.md': '# P' });
    const { post, req } = client(root);
    writeRunState(root, state({ runId: 'r1', tasksHash: 'stale' }));
    const res = await post('/api/runs/r1/resume');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('tasks.md changed');
    await writeTree(root, { '.ralph/runs/bad.state.json': '{oops' });
    expect((await post('/api/runs/bad/resume')).status).toBe(400);
    expect((await req('/api/runs/bad/state')).status).toBe(400);
    expect((await req('/api/runs/nope/state')).status).toBe(404);
  });

  it('Paused run does not block others', async () => {
    const root = await initRepo({ 'openspec/changes/demo/tasks.md': TASKS, 'openspec/changes/demo/proposal.md': '# P' });
    const { post } = client(root);
    writeRunState(root, state({ runId: 'r1' }));
    expect((await post('/api/validate')).status).toBe(202);
  });

  it('Discard deletes only the state file of a paused or interrupted run', async () => {
    const root = await initRepo({ 'openspec/changes/demo/tasks.md': TASKS, 'openspec/changes/demo/proposal.md': '# P' });
    const { post } = client(root);
    writeRunState(root, state({ runId: 'r1' }));
    writeRunState(root, state({ runId: 'done', status: 'finished' }));
    await writeTree(root, { '.ralph/runs/r1.jsonl': '{"type":"run_started","kind":"implement","runId":"r1","seq":0,"ts":"x"}\n' });
    expect((await post('/api/runs/done/discard')).status).toBe(400);
    expect((await post('/api/runs/r1/discard')).status).toBe(200);
    expect(() => readRunState(root, 'r1')).toThrow(/not found/);
    expect(readFileSync(runLogPath(root, 'r1'), 'utf8')).toContain('run_started');
  });
});

describe('Crash detection on start', () => {
  it('Running becomes interrupted (a new app instance)', async () => {
    const root = await tempDir('ralph-crash-');
    writeRunState(root, state({ runId: 'a', status: 'running' }));
    writeRunState(root, state({ runId: 'b', status: 'paused' }));
    await writeTree(root, { '.ralph/runs/a.jsonl': '{"type":"run_started","kind":"implement","runId":"a","seq":0,"ts":"x"}\n' });
    const claude = fakeSpawnClaude({ lines: [resultLine(0.1)] });
    const app = createApp({ root, recordRecent: false, deps: { spawnClaude: claude.spawnClaude } });
    expect(readRunState(root, 'a').status).toBe('interrupted');
    expect(readRunState(root, 'b').status).toBe('paused');
    expect(readFileSync(runLogPath(root, 'a'), 'utf8').trim().split('\n').at(-1)).toContain('"type":"run_interrupted"');
    expect(claude.calls).toHaveLength(0);
    const list = (await (await app.request(`${BASE}/api/runs/resumable`)).json()) as Array<{ runId: string; status: string }>;
    expect(list.map((r) => [r.runId, r.status]).sort()).toEqual([
      ['a', 'interrupted'],
      ['b', 'paused'],
    ]);
  });
});
