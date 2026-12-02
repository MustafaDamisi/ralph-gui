import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { RunnerDeps } from '../../src/core/runner.js';
import { createApp } from '../../src/server/app.js';
import { fakeSpawnClaude, resultLine, type Script } from '../fakes/fake-claude.js';
import { tempDir, writeTree } from '../core/helpers.js';

const BASE = 'http://127.0.0.1:4317';
const TASKS = '## 1. S\n- [ ] 1.1 First\n- [ ] 1.2 Second\n';

async function setup(script: Script = { lines: [resultLine(0.1)] }, extraDeps: Partial<RunnerDeps> = {}) {
  const root = await tempDir('ralph-app-');
  await writeTree(root, {
    'package.json': JSON.stringify({ name: 'target', scripts: { test: 'vitest' } }),
    'openspec/project.md': '# Target',
    'openspec/changes/demo/tasks.md': TASKS,
    'openspec/changes/demo/proposal.md': '# Demo proposal',
    'openspec/changes/demo/specs/core/spec.md': '# Core spec',
  });
  const claude = fakeSpawnClaude(script);
  const deps: Partial<RunnerDeps> = { spawnClaude: claude.spawnClaude, exec: async () => ({ exitCode: 0, output: 'ok' }), ...extraDeps };
  const app = createApp({ root, deps });
  const req = (p: string, init?: RequestInit) => app.request(`${BASE}${p}`, init);
  const post = (p: string, body?: unknown) =>
    req(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { root, app, req, post, claude };
}

describe('Local-only server', () => {
  it('Foreign host rejected', async () => {
    const { app } = await setup();
    const res = await app.request('http://evil.example/api/workspace', { headers: { Host: 'evil.example' } });
    expect(res.status).toBe(403);
  });

  it('accepts 127.0.0.1 and localhost with the right port', async () => {
    const { app } = await setup();
    expect((await app.request(`${BASE}/api/workspace`)).status).toBe(200);
    expect((await app.request('http://localhost:4317/api/workspace')).status).toBe(200);
    expect((await app.request('http://localhost:9999/api/workspace')).status).toBe(403);
  });

  it('rejects cross-origin writes', async () => {
    const { req } = await setup();
    const res = await req('/api/validate', { method: 'POST', headers: { Origin: 'https://evil.example' } });
    expect(res.status).toBe(403);
  });
});

describe('Workspace endpoints', () => {
  it('GET /api/workspace returns the workspace', async () => {
    const { req, root } = await setup();
    const body = (await (await req('/api/workspace')).json()) as { root: string; hasOpenSpec: boolean; changes: string[] };
    expect(body.root).toBe(path.resolve(root));
    expect(body.hasOpenSpec).toBe(true);
    expect(body.changes).toEqual(['demo']);
  });

  it('POST /api/workspace/init initializes a plain repo', async () => {
    const root = await tempDir('ralph-app-plain-');
    const app = createApp({ root });
    const res = await app.request(`${BASE}/api/workspace/init`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { hasOpenSpec: boolean }).hasOpenSpec).toBe(true);
  });

  it('Read a change', async () => {
    const { req } = await setup();
    const res = await req('/api/changes/demo');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tasks: unknown[]; proposal: string; specs: Array<{ path: string; content: string }> };
    expect(body.tasks).toHaveLength(2);
    expect(body.proposal).toBe('# Demo proposal');
    expect(body.specs).toEqual([{ path: 'specs/core/spec.md', content: '# Core spec' }]);
  });

  it('404 for a missing change, 400 for a bad name', async () => {
    const { req } = await setup();
    expect((await req('/api/changes/nope')).status).toBe(404);
    expect((await req('/api/changes/..%2F..')).status).toBe(400);
  });

  it('Path traversal blocked', async () => {
    const { req, root } = await setup();
    const before = await readFile(path.join(root, 'package.json'), 'utf8');
    const res = await req('/api/changes/demo/files', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '../../package.json', content: 'pwned' }),
    });
    expect(res.status).toBe(400);
    expect(await readFile(path.join(root, 'package.json'), 'utf8')).toBe(before);
  });

  it('PUT writes a file inside the change', async () => {
    const { req, root } = await setup();
    const res = await req('/api/changes/demo/files', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'specs/core/spec.md', content: '# edited' }),
    });
    expect(res.status).toBe(200);
    expect(await readFile(path.join(root, 'openspec/changes/demo/specs/core/spec.md'), 'utf8')).toBe('# edited');
  });
});

describe('Run endpoints', () => {
  it('Invalid mode', async () => {
    const { post } = await setup();
    expect((await post('/api/runs', { change: 'demo', taskIds: ['1.1'], mode: 'forever' })).status).toBe(400);
  });

  it('rejects unknown task ids and missing body fields', async () => {
    const { post } = await setup();
    expect((await post('/api/runs', { change: 'demo', taskIds: ['9.9'], mode: 'single' })).status).toBe(400);
    expect((await post('/api/runs', { change: 'demo', taskIds: [], mode: 'single' })).status).toBe(400);
    expect((await post('/api/plan', { idea: '  ' })).status).toBe(400);
  });

  it('One run at a time', async () => {
    const { post, app, claude } = await setup({ hang: true }, { kill: (child) => (child as unknown as { exit(c: number): void }).exit(1) });
    const first = await post('/api/runs', { change: 'demo', taskIds: ['1.1'], mode: 'single' });
    expect(first.status).toBe(202);
    await vi.waitFor(() => expect(claude.calls).toHaveLength(1), { timeout: 15_000, interval: 50 });
    expect((await post('/api/runs', { change: 'demo', taskIds: ['1.2'], mode: 'single' })).status).toBe(409);
    expect((await post('/api/validate')).status).toBe(409);
    expect((await post('/api/plan', { idea: 'x' })).status).toBe(409);

    const { runId } = (await first.json()) as { runId: string };
    expect((await post(`/api/runs/${runId}/stop`)).status).toBe(200);
    await vi.waitFor(() => expect(app.state.activeRun).toBeUndefined(), { timeout: 15_000, interval: 50 });
    expect(app.state.runs.get(runId)?.status).toBe('stopped');
  });

  it('Events streamed', async () => {
    const { post, req } = await setup();
    const res = await post('/api/runs', { change: 'demo', taskIds: ['1.1'], mode: 'single' });
    const { runId } = (await res.json()) as { runId: string };
    const events = await req(`/api/runs/${runId}/events`);
    expect(events.status).toBe(200);
    expect(events.headers.get('content-type')).toContain('text/event-stream');
    const text = await events.text();
    expect(text).toContain('"type":"run_started"');
    expect(text).toContain('"type":"run_finished"');
    expect(text).toMatch(/^id: 0$/m);
  });

  it('resumes after Last-Event-ID', async () => {
    const { post, req } = await setup();
    const { runId } = (await (await post('/api/validate')).json()) as { runId: string };
    await (await req(`/api/runs/${runId}/events`)).text();
    const text = await (await req(`/api/runs/${runId}/events`, { headers: { 'Last-Event-ID': '0' } })).text();
    expect(text).not.toContain('"type":"run_started"');
    expect(text).toContain('"type":"run_finished"');
  });

  it('404 for unknown run', async () => {
    const { req, post } = await setup();
    expect((await req('/api/runs/nope/events')).status).toBe(404);
    expect((await post('/api/runs/nope/stop')).status).toBe(404);
  });
});

describe('Plan run', () => {
  it('Plan has no shell and New change reported', async () => {
    const { post, req, claude } = await setup({
      lines: [resultLine(0.3)],
      onSpawn: (_args, cwd) => writeTree(cwd, { 'openspec/changes/new-thing/tasks.md': '- [ ] 1.1 New' }),
    });
    const res = await post('/api/plan', { idea: 'add dark mode' });
    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as { runId: string };
    const text = await (await req(`/api/runs/${runId}/events`)).text();
    const finished = text
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => JSON.parse(l.slice(6)) as { type: string; newChanges?: string[] })
      .find((e) => e.type === 'run_finished');
    expect(finished?.newChanges).toEqual(['new-thing']);
    const args = claude.calls[0]!.args;
    const tools = args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--max-budget-usd'));
    expect(tools.some((t) => t.startsWith('Bash'))).toBe(false);
    expect(args[1]).toContain('# Target');
  });
});

describe('Static UI', () => {
  it('serves index.html and blocks traversal', async () => {
    const root = await tempDir('ralph-app-static-');
    const web = path.join(root, 'web');
    await writeTree(web, { 'index.html': '<!doctype html><title>Ralph</title>', 'assets/app.js': 'console.log(1)' });
    const app = createApp({ root, staticDir: web });
    const index = await app.request(`${BASE}/`);
    expect(await index.text()).toContain('<title>Ralph</title>');
    const js = await app.request(`${BASE}/assets/app.js`);
    expect(js.headers.get('content-type')).toContain('javascript');
    const spa = await app.request(`${BASE}/somewhere`);
    expect(await spa.text()).toContain('Ralph');
  });
});
