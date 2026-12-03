import { chmodSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { fakeSpawnClaude, type Script } from '../fakes/fake-claude.js';
import { git, gitAvailable, initRepo, isolateGitConfig } from '../core/git-helpers.js';
import { writeTree } from '../core/helpers.js';

const BASE = 'http://127.0.0.1:4317';
const WAIT = { timeout: 15_000, interval: 20 };
const answer = (text: string): Script => ({ lines: [{ type: 'result', subtype: 'success', total_cost_usd: 0.004, is_error: false, result: text }] });

function client(root: string, script: Script | ((n: number) => Script) = answer('feat: x\n\n- y')) {
  const claude = fakeSpawnClaude(script);
  const app = createApp({ root, recordRecent: false, deps: { spawnClaude: claude.spawnClaude, exec: async () => ({ exitCode: 0, output: '' }) } });
  const req = (p: string, init?: RequestInit) => app.request(`${BASE}${p}`, init);
  const post = (p: string, body: unknown = {}) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { app, req, post, claude };
}

describe.skipIf(!gitAvailable)('AI commit endpoints', () => {
  beforeAll(isolateGitConfig);

  it('Preview then commit an edited message', async () => {
    const root = await initRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    await writeTree(root, { 'a.txt': 'a2\n', 'b.txt': 'b2\n' });
    const { req, post, claude } = client(root);

    const status = (await (await req('/api/git/status')).json()) as { uncommitted: number; files: Array<{ path: string; status: string }> };
    expect(status.uncommitted).toBe(2);
    expect(status.files.map((f) => `${f.status} ${f.path}`).sort()).toEqual(['M a.txt', 'M b.txt']);

    const preview = await post('/api/git/commit/preview', {});
    expect(preview.status).toBe(200);
    const body = (await preview.json()) as { message: string; costUsd: number; files: string[]; model: string | null; modelSource: string; runId: string };
    expect(body.message).toBe('feat: x\n\n- y');
    expect(body.costUsd).toBe(0.004);
    expect(body.files.sort()).toEqual(['a.txt', 'b.txt']);
    expect(body).toMatchObject({ model: null, modelSource: 'default' });
    expect(claude.calls).toHaveLength(1);
    const head = git(root, 'rev-parse', 'HEAD');
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head); // preview never commits

    const commit = await post('/api/git/commit', { message: 'fix: edited', files: ['a.txt'] });
    expect(commit.status).toBe(200);
    expect(((await commit.json()) as { commit: string }).commit).toBe(git(root, 'rev-parse', 'HEAD'));
    expect(git(root, 'log', '-1', '--format=%s')).toBe('fix: edited');
    expect(git(root, 'show', '--name-only', '--format=', 'HEAD')).toBe('a.txt');
    expect(claude.calls).toHaveLength(1); // commit never calls Claude
  });

  it('Refusals', async () => {
    const root = await initRepo({ 'a.txt': 'a\n' });
    await writeTree(root, { 'a.txt': 'a2\n' });
    // The first preview hangs, so it is the active run while the other requests come in.
    const { post, claude } = client(root, (n) => (n === 0 ? { ...answer('feat: x'), hang: true } : answer('feat: x')));

    git(root, 'checkout', '-q', '-b', 'ralph/x');
    expect((await post('/api/git/commit/preview', {})).status).toBe(400);
    git(root, 'checkout', '-q', 'main');
    expect((await post('/api/git/commit/preview', { files: [] })).status).toBe(400);
    expect((await post('/api/git/commit/preview', { model: 'a b' })).status).toBe(400);
    expect(claude.calls).toHaveLength(0);

    const pending = post('/api/git/commit/preview', {});
    await vi.waitFor(() => expect(claude.calls).toHaveLength(1), WAIT);
    expect((await post('/api/git/commit/preview', {})).status).toBe(409);
    expect((await post('/api/git/commit', { message: 'fix: a', files: ['a.txt'] })).status).toBe(409);
    expect(claude.calls).toHaveLength(1);
    claude.calls[0]!.child.exit(0);
    expect((await pending).status).toBe(200);

    expect((await post('/api/git/commit', { message: '  ', files: ['a.txt'] })).status).toBe(400);
    expect((await post('/api/git/commit', { message: 'fix: a', files: ['nope.txt'] })).status).toBe(400);
  });

  it('refuses a repo without commits and a detached HEAD', async () => {
    const root = await initRepo({ 'a.txt': 'a\n' });
    await writeTree(root, { 'a.txt': 'a2\n' });
    git(root, 'checkout', '-q', '--detach');
    const { post } = client(root);
    const res = await post('/api/git/commit', { message: 'fix: a', files: ['a.txt'] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('detached');
  });

  it('Secrets never reach Claude', async () => {
    const root = await initRepo({ 'src/a.ts': 'export const a = 1;\n' });
    await writeTree(root, { '.env': 'API_KEY=SUPER_SECRET\n', 'src/a.ts': 'export const a = 2;\n' });
    const { req, post, claude } = client(root);
    const status = (await (await req('/api/git/status')).json()) as { files: Array<{ path: string; excluded?: boolean }> };
    expect(status.files.find((f) => f.path === '.env')?.excluded).toBe(true);
    const res = await post('/api/git/commit/preview', {});
    expect(res.status).toBe(200);
    expect(((await res.json()) as { excluded: string[] }).excluded).toEqual(['.env']);
    const prompt = claude.calls[0]!.args[1]!;
    expect(prompt).toContain('export const a = 2;');
    expect(prompt).not.toContain('SUPER_SECRET');
    expect(prompt).not.toContain('.env');
  });

  it('shows hook output when a hook fails', async () => {
    const root = await initRepo({ 'a.txt': 'a\n' });
    await writeTree(root, { 'a.txt': 'a2\n', '.git/hooks/pre-commit': '#!/bin/sh\necho "lint failed"\nexit 1\n' });
    chmodSync(path.join(root, '.git', 'hooks', 'pre-commit'), 0o755);
    const { post } = client(root);
    const res = await post('/api/git/commit', { message: 'fix: a', files: ['a.txt'] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('lint failed');
  });
});
