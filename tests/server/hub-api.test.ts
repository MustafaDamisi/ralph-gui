import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunnerDeps } from '../../src/core/runner.js';
import { createApp } from '../../src/server/app.js';
import { fakeSpawnClaude, resultLine, type Script } from '../fakes/fake-claude.js';
import { tempDir, writeTree } from '../core/helpers.js';

const BASE = 'http://127.0.0.1:4317';
const WAIT = { timeout: 15_000, interval: 50 };

beforeEach(async () => {
  process.env.RALPH_GUI_HOME = await tempDir('ralph-home-');
});

async function repo(change: string, tasks = '- [ ] 1.1 First\n'): Promise<string> {
  const dir = await tempDir('ralph-hub-');
  await writeTree(dir, {
    'package.json': JSON.stringify({ scripts: { test: 'x' } }),
    [`openspec/changes/${change}/tasks.md`]: tasks,
    [`openspec/changes/${change}/proposal.md`]: '# P',
  });
  return dir;
}

function makeApp(root: string, script: Script = { lines: [resultLine(0.25)] }, extra: Partial<RunnerDeps> = {}) {
  const claude = fakeSpawnClaude(script);
  const deps: Partial<RunnerDeps> = {
    spawnClaude: claude.spawnClaude,
    exec: async () => ({ exitCode: 0, output: 'ok' }),
    kill: (child) => (child as unknown as { exit(code: number): void }).exit(1),
    ...extra,
  };
  const app = createApp({ root, deps });
  const req = (p: string, init?: RequestInit) => app.request(`${BASE}${p}`, init);
  const send = (method: string, p: string, body?: unknown) =>
    req(p, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const json = async <T>(p: string): Promise<T> => (await (await req(p)).json()) as T;
  return { app, req, send, json, claude };
}

describe('Switchable workspace', () => {
  it('Switch repos: workspace, recent list', async () => {
    const a = await repo('demo');
    const b = await repo('other');
    const { send, json } = makeApp(a);
    const res = await send('POST', '/api/workspace/open', { path: b });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { root: string }).root).toBe(path.resolve(b));
    const ws = await json<{ root: string; changes: string[] }>('/api/workspace');
    expect(ws.root).toBe(path.resolve(b));
    expect(ws.changes).toEqual(['other']);
    await vi.waitFor(async () => {
      const recent = await json<Array<{ path: string }>>('/api/recent');
      expect(recent.map((r) => r.path)).toEqual([path.resolve(b), path.resolve(a)]);
    }, WAIT);
  });

  it('Bad path: 400 and root unchanged', async () => {
    const a = await repo('demo');
    const { send, json } = makeApp(a);
    expect((await send('POST', '/api/workspace/open', { path: path.join(a, 'missing') })).status).toBe(400);
    expect((await send('POST', '/api/workspace/open', {})).status).toBe(400);
    expect((await json<{ root: string }>('/api/workspace')).root).toBe(path.resolve(a));
  });

  it('Busy: 409 while a run is active', async () => {
    const a = await repo('demo');
    const b = await repo('other');
    const { send, claude } = makeApp(a, { hang: true });
    const run = await send('POST', '/api/runs', { change: 'demo', taskIds: ['1.1'], mode: 'single' });
    const { runId } = (await run.json()) as { runId: string };
    await vi.waitFor(() => expect(claude.calls).toHaveLength(1), WAIT);
    expect((await send('POST', '/api/workspace/open', { path: b })).status).toBe(409);
    await send('POST', `/api/runs/${runId}/stop`);
  });

  it('a run started before a switch stays readable afterwards', async () => {
    const a = await repo('demo');
    const b = await repo('other');
    const { send, req, app } = makeApp(a);
    const { runId } = (await (await send('POST', '/api/runs', { change: 'demo', taskIds: ['1.1'], mode: 'single' })).json()) as { runId: string };
    await vi.waitFor(() => expect(app.state.activeRun).toBeUndefined(), WAIT);
    expect((await send('POST', '/api/workspace/open', { path: b })).status).toBe(200);
    const text = await (await req(`/api/runs/${runId}/events`)).text();
    expect(text).toContain('"type":"run_finished"');
    expect(text).toContain('"change":"demo"');
  });
});

describe('Hub read endpoints', () => {
  it('History after a run', async () => {
    const a = await repo('demo');
    const { send, req, json } = makeApp(a);
    const { runId } = (await (await send('POST', '/api/runs', { change: 'demo', taskIds: ['1.1'], mode: 'single' })).json()) as { runId: string };
    await (await req(`/api/runs/${runId}/events`)).text();
    const history = await json<{ runs: Array<{ id: string; kind: string; totalCostUsd: number }>; totals: { allTime: number } }>('/api/history');
    expect(history.runs[0]).toMatchObject({ id: runId, kind: 'implement', totalCostUsd: 0.25 });
    expect(history.totals.allTime).toBe(0.25);
  });

  it('Log of a past run after restart', async () => {
    const a = await repo('demo');
    const first = makeApp(a);
    const { runId } = (await (await first.send('POST', '/api/runs', { change: 'demo', taskIds: ['1.1'], mode: 'single' })).json()) as { runId: string };
    await (await first.req(`/api/runs/${runId}/events`)).text();
    const second = makeApp(a);
    const res = await second.req(`/api/runs/${runId}/log`);
    expect(res.status).toBe(200);
    const { events } = (await res.json()) as { events: Array<{ type: string }> };
    expect(events[0]!.type).toBe('run_started');
    expect(events.at(-1)!.type).toBe('run_finished');
    expect((await second.req('/api/runs/nope/log')).status).toBe(404);
  });

  it('overview and specs; unknown spec domain is 404', async () => {
    const a = await repo('demo');
    await writeTree(a, { 'openspec/specs/api/spec.md': '## Purpose\nHTTP\n\n### Requirement: R\n#### Scenario: s\n' });
    const { req, json } = makeApp(a);
    const overview = await json<{ changes: unknown[]; git: unknown }>('/api/overview');
    expect(overview.changes).toEqual([{ name: 'demo', done: 0, total: 1 }]);
    expect(overview.git).toBeNull();
    expect(await json('/api/specs')).toEqual([{ domain: 'api', purpose: 'HTTP', requirementCount: 1, scenarioCount: 1 }]);
    expect(((await json<{ requirements: unknown[] }>('/api/specs/api')).requirements)).toEqual([{ name: 'R', scenarios: ['s'] }]);
    expect((await req('/api/specs/nope')).status).toBe(404);
  });
});

describe('Config endpoints', () => {
  it('Save settings', async () => {
    const a = await repo('demo');
    const { send, json } = makeApp(a);
    const initial = await json<{ values: object; effective: { runBudgetUsd: number }; detectedValidators: unknown[] }>('/api/config');
    expect(initial.values).toEqual({});
    expect(initial.detectedValidators).toEqual([{ id: 'test', command: 'npm run test' }]);
    const res = await send('PUT', '/api/config', { runBudgetUsd: 2 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { values: object; effective: { runBudgetUsd: number } };
    expect(body.effective.runBudgetUsd).toBe(2);
    expect(body.values).toEqual({ runBudgetUsd: 2 });
  });

  it('Bypass refused: 400, file unchanged; warnings reported', async () => {
    const a = await repo('demo');
    await writeTree(a, { '.ralph/config.json': '{"allowedTools":["Read","Bash"]}' });
    const { send, json } = makeApp(a);
    const res = await send('PUT', '/api/config', { permissionMode: 'bypassPermissions' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('permissionMode');
    expect(await readFile(path.join(a, '.ralph/config.json'), 'utf8')).toBe('{"allowedTools":["Read","Bash"]}');
    expect((await json<{ warnings: string[] }>('/api/config')).warnings[0]).toMatch(/unrestricted/);
  });

  it('invalid file is reported but readable', async () => {
    const a = await repo('demo');
    await writeTree(a, { '.ralph/config.json': '{"isolation":"worktree"}' });
    const body = await makeApp(a).json<{ effective: unknown; error: string; values: object }>('/api/config');
    expect(body.effective).toBeNull();
    expect(body.error).toMatch(/isolation/);
    expect(body.values).toEqual({ isolation: 'worktree' });
  });
});

describe('Archive endpoint', () => {
  it('Archive through the API', async () => {
    const a = await repo('demo', '- [x] 1.1 Done\n');
    const { send, req, json } = makeApp(a);
    const res = await send('POST', '/api/changes/demo/archive', {});
    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as { runId: string };
    const text = await (await req(`/api/runs/${runId}/events`)).text();
    expect(text).toMatch(/"type":"run_finished","status":"completed"/);
    expect((await json<{ changes: string[] }>('/api/workspace')).changes).toEqual([]);
  });

  it('Unknown change, bad body, busy', async () => {
    const a = await repo('demo', '- [ ] 1.1 Open\n');
    const { send, claude } = makeApp(a, { hang: true });
    expect((await send('POST', '/api/changes/nope/archive')).status).toBe(404);
    expect((await send('POST', '/api/changes/demo/archive', { allowOpen: 'x' })).status).toBe(400);
    const run = await send('POST', '/api/runs', { change: 'demo', taskIds: ['1.1'], mode: 'single' });
    const { runId } = (await run.json()) as { runId: string };
    await vi.waitFor(() => expect(claude.calls).toHaveLength(1), WAIT);
    expect((await send('POST', '/api/changes/demo/archive')).status).toBe(409);
    expect((await send('PUT', '/api/config', {})).status).toBe(409);
    await send('POST', `/api/runs/${runId}/stop`);
  });
});
