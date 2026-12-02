import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LaunchCommand } from '../../src/core/launch.js';
import { createApp } from '../../src/server/app.js';
import { gitAvailable, initRepo, isolateGitConfig } from '../core/git-helpers.js';
import { tempDir, writeTree } from '../core/helpers.js';

const BASE = 'http://127.0.0.1:4317';

beforeEach(async () => {
  process.env.RALPH_GUI_HOME = await tempDir('ralph-home-');
});

function client(root: string, launched: Array<{ cmd: LaunchCommand; cwd: string }> = []) {
  const app = createApp({
    root,
    launcher: async (cmd, cwd) => {
      if (cmd.command === 'boom') throw new Error('nope');
      launched.push({ cmd, cwd });
    },
  });
  const req = (p: string, init?: RequestInit) => app.request(`${BASE}${p}`, init);
  const post = (p: string, body?: unknown) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  return { app, req, post, launched };
}

describe.skipIf(!gitAvailable)('Git setup endpoints', () => {
  beforeAll(isolateGitConfig);

  it('Init, preview, commit', async () => {
    const root = await tempDir('ralph-qa-');
    await writeTree(root, { 'src/a.ts': 'x', 'openspec/changes/demo/tasks.md': '- [ ] 1.1 A\n' });
    const { req, post } = client(root);
    const ws0 = (await (await req('/api/workspace')).json()) as { isolation: string };
    expect(ws0.isolation).toBe('none');
    expect((await post('/api/git/init')).status).toBe(200);
    const preview = await req('/api/git/initial-commit/preview');
    expect(preview.status).toBe(200);
    expect(((await preview.json()) as { files: string[] }).files).toContain('src/a.ts');
    const commit = await post('/api/git/initial-commit', { name: 'Dev', email: 'dev@example.com' });
    expect(commit.status).toBe(200);
    expect(((await commit.json()) as { commit: string }).commit).toMatch(/^[0-9a-f]{40}$/);
    expect(((await (await req('/api/workspace')).json()) as { isolation: string }).isolation).toBe('branch');
  });

  it('Init twice: 400', async () => {
    const root = await initRepo({ 'a.txt': 'a' });
    expect((await client(root).post('/api/git/init')).status).toBe(400);
  });

  it('commit errors are 400 with the message', async () => {
    const root = await tempDir('ralph-qa-');
    await writeTree(root, { 'a.txt': 'a' });
    const { post } = client(root);
    await post('/api/git/init');
    const res = await post('/api/git/initial-commit', {});
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/name and email/);
  });
});

describe('Open endpoint', () => {
  it('Open editor uses the configured editor with cwd = root', async () => {
    const root = await tempDir('ralph-qa-');
    await writeTree(root, { '.ralph/config.json': '{"editor":"cursor"}' });
    const { post, launched } = client(root);
    expect((await post('/api/open', { target: 'editor' })).status).toBe(200);
    expect(launched).toHaveLength(1);
    expect(launched[0]!.cwd).toBe(root);
    expect([launched[0]!.cmd.command, ...launched[0]!.cmd.args]).toContain('cursor');
  });

  it('Unknown target: 400', async () => {
    const root = await tempDir('ralph-qa-');
    const { post, launched } = client(root);
    expect((await post('/api/open', { target: 'calc' })).status).toBe(400);
    expect(launched).toEqual([]);
  });
});

describe('Model on run endpoints', () => {
  it('Invalid model: 400 and no run active', async () => {
    const root = await tempDir('ralph-qa-');
    await writeTree(root, { 'openspec/changes/demo/tasks.md': '- [ ] 1.1 A\n' });
    const { post, app } = client(root);
    expect((await post('/api/runs', { change: 'demo', taskIds: ['1.1'], mode: 'single', model: 'opus; rm -rf /' })).status).toBe(400);
    expect((await post('/api/plan', { idea: 'x', model: 'a b' })).status).toBe(400);
    expect(app.state.activeRun).toBeUndefined();
  });
});
