import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { fakeSpawnClaude, resultLine } from '../fakes/fake-claude.js';
import { tempDir, writeTree } from '../core/helpers.js';

const BASE = 'http://127.0.0.1:4317';
const FIXTURE = readFileSync(path.join(process.cwd(), 'tests', 'fixtures', 'history-run.jsonl'), 'utf8');

async function client(files: Record<string, string> = { '.ralph/runs/fx.jsonl': FIXTURE }, hang = false) {
  const root = await tempDir('ralph-hapi-');
  await writeTree(root, { 'openspec/changes/demo/tasks.md': '- [ ] 1.1 A\n', ...files });
  const claude = fakeSpawnClaude({ lines: [resultLine(0.1)], hang });
  const app = createApp({ root, recordRecent: false, deps: { spawnClaude: claude.spawnClaude, exec: async () => ({ exitCode: 0, output: '' }) } });
  const req = (p: string, init?: RequestInit) => app.request(`${BASE}${p}`, init);
  return { root, app, req, claude };
}

describe('History query endpoints', () => {
  it('no parameters: runs, totals and totalCount', async () => {
    const { req } = await client();
    const body = (await (await req('/api/history')).json()) as { runs: Array<{ id: string; tasksBreakdown: unknown[] }>; totals: { allTime: number }; totalCount: number };
    expect(body.totalCount).toBe(1);
    expect(body.runs[0]!.id).toBe('fx');
    expect(body.runs[0]!.tasksBreakdown).toHaveLength(3);
    expect(body.totals.allTime).toBe(0.95);
  });

  it('Validation', async () => {
    const { req } = await client();
    for (const q of ['from=yesterday', 'sort=size', 'limit=500', 'limit=0', 'offset=-1', 'kind=nonsense', 'to=2026-13-45x']) {
      expect((await req(`/api/history?${q}`)).status, q).toBe(400);
    }
    expect((await req('/api/history?from=2026-01-01&to=2026-12-31&sort=cost:asc&limit=200&q=demo')).status).toBe(200);
  });

  it('Export download', async () => {
    const { req } = await client();
    const res = await req('/api/history/export?format=csv');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/csv/);
    expect(res.headers.get('content-disposition')).toMatch(/attachment; filename="ralph-history-.*\.csv"/);
    expect((await res.text()).split('\r\n')[0]).toContain('runId,change,kind');
    const json = await req('/api/history/export?format=json&change=demo');
    expect(json.headers.get('content-disposition')).toMatch(/\.json"/);
    expect(((await json.json()) as unknown[]).length).toBe(1);
    expect((await req('/api/history/export?format=xml')).status).toBe(400);
  });

  it('stats', async () => {
    const { req } = await client();
    const stats = (await (await req('/api/history/stats')).json()) as { totalRuns: number; byModel: Record<string, unknown> };
    expect(stats.totalRuns).toBe(1);
    expect(Object.keys(stats.byModel)).toEqual(['sonnet']);
  });

  it('delete: 404 when unknown, 409 when active, 200 removes the log', async () => {
    const { root, req, claude } = await client({ '.ralph/runs/fx.jsonl': FIXTURE }, true);
    expect((await req('/api/runs/nope', { method: 'DELETE' })).status).toBe(404);
    const start = await req('/api/runs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ change: 'demo', taskIds: ['1.1'], mode: 'single' }) });
    const { runId } = (await start.json()) as { runId: string };
    await vi.waitFor(() => expect(claude.calls).toHaveLength(1), { timeout: 15_000, interval: 20 });
    expect((await req(`/api/runs/${runId}`, { method: 'DELETE' })).status).toBe(409);
    claude.calls[0]!.child.exit(0);
    expect((await req('/api/runs/fx', { method: 'DELETE' })).status).toBe(200);
    expect(existsSync(path.join(root, '.ralph', 'runs', 'fx.jsonl'))).toBe(false);
  });
});
