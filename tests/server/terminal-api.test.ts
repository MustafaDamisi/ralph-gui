import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TerminalManager } from '../../src/core/terminal.js';
import { createApp } from '../../src/server/app.js';
import { fakePtyFactory } from '../fakes/fake-pty.js';
import { tempDir, writeTree } from '../core/helpers.js';

const BASE = 'http://127.0.0.1:4317';

beforeEach(async () => {
  process.env.RALPH_GUI_HOME = await tempDir('ralph-home-');
});

async function setup(options: { loadPty?: () => Promise<never>; config?: string } = {}) {
  const root = await tempDir('ralph-term-');
  if (options.config) await writeTree(root, { '.ralph/config.json': options.config });
  const f = fakePtyFactory({ echo: true });
  const killed: number[] = [];
  const terminals = new TerminalManager({ loadPty: options.loadPty ?? f.loadPty, killTree: (pid) => killed.push(pid), platform: 'win32' });
  const app = createApp({ root, terminals });
  const req = (p: string, init?: RequestInit) => app.request(`${BASE}${p}`, init);
  const token = ((await (await req('/api/session')).json()) as { token: string }).token;
  const call = (method: string, p: string, body?: unknown, tok: string | null = token) =>
    req(p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(tok !== null ? { 'X-Ralph-Token': tok } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  return { app, req, call, token, f, killed, root };
}

describe('Session token', () => {
  it('Token required', async () => {
    const { call, token } = await setup();
    expect((await call('POST', '/api/terminals', { cols: 80, rows: 24 }, null)).status).toBe(401);
    expect((await call('POST', '/api/terminals', { cols: 80, rows: 24 }, 'f'.repeat(64))).status).toBe(401);
    expect((await call('POST', '/api/terminals', { cols: 80, rows: 24 }, token.slice(0, 10))).status).toBe(401);
    expect((await call('POST', '/api/terminals', { cols: 80, rows: 24 })).status).toBe(201);
  });

  it('Token changes per start', async () => {
    const a = await setup();
    const b = await setup();
    expect(a.token).toMatch(/^[0-9a-f]{64}$/);
    expect(b.token).toMatch(/^[0-9a-f]{64}$/);
    expect(a.token).not.toBe(b.token);
  });
});

describe('Terminal endpoints', () => {
  it('Round trip: input echoed on the stream, then exit', async () => {
    const { call, req, token, f, root } = await setup();
    const created = await call('POST', '/api/terminals', { cols: 100, rows: 30 });
    const { id, cwd } = (await created.json()) as { id: string; cwd: string };
    expect(cwd).toBe(root);
    const streamText = (await req(`/api/terminals/${id}/stream?token=${token}`)).text();
    expect((await call('POST', `/api/terminals/${id}/input`, { data: 'echo hi\r' })).status).toBe(200);
    await vi.waitFor(() => expect(f.spawned[0]!.pty.written).toEqual(['echo hi\r']));
    f.spawned[0]!.pty.exit(0);
    const text = await streamText;
    expect(text).toContain('"type":"data"');
    expect(text).toContain('echo hi');
    expect(text.indexOf('echo hi')).toBeLessThan(text.indexOf('"type":"exit"'));
    expect(((await (await call('GET', '/api/terminals')).json()) as unknown[]).length).toBe(0);
  });

  it('stream needs the token, list/resize/close work, unknown ids are 404', async () => {
    const { call, req, f, killed } = await setup();
    const { id } = (await (await call('POST', '/api/terminals', { cols: 80, rows: 24 })).json()) as { id: string };
    expect((await req(`/api/terminals/${id}/stream`)).status).toBe(401);
    expect(((await (await call('GET', '/api/terminals')).json()) as Array<{ id: string }>).map((t) => t.id)).toEqual([id]);
    expect((await call('POST', `/api/terminals/${id}/resize`, { cols: 120, rows: 40 })).status).toBe(200);
    expect(f.spawned[0]!.pty.sizes).toEqual([[120, 40]]);
    expect((await call('DELETE', `/api/terminals/${id}`)).status).toBe(200);
    expect(killed).toEqual([f.spawned[0]!.pty.pid]);
    expect((await call('POST', `/api/terminals/${id}/input`, { data: 'x' })).status).toBe(404);
    expect((await call('DELETE', '/api/terminals/nope')).status).toBe(404);
  });

  it('Unavailable: 503 with the install hint', async () => {
    const { call } = await setup({
      loadPty: async () => {
        throw new Error('missing');
      },
    });
    const res = await call('POST', '/api/terminals', { cols: 80, rows: 24 });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/npm install @lydell\/node-pty/);
  });

  it('Disabled per repo: 403', async () => {
    const { call } = await setup({ config: '{"terminal": false}' });
    const res = await call('POST', '/api/terminals', { cols: 80, rows: 24 });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toContain('.ralph/config.json');
  });
});
