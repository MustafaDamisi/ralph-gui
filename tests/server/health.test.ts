import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp, packageVersion } from '../../src/server/app.js';
import { tempDir, writeTree } from '../core/helpers.js';

const BASE = 'http://127.0.0.1:4317';
const pkgVersion = (JSON.parse(readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as { version: string }).version;

describe('Health endpoint', () => {
  it('Health', async () => {
    const check = vi.fn(() => true);
    const app = createApp({ root: await tempDir(), recordRecent: false, claudeCheck: check });
    const res = await app.request(`${BASE}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: pkgVersion, claude: 'ok' });
    await app.request(`${BASE}/api/health`);
    expect(check).toHaveBeenCalledTimes(1); // cached
    expect(packageVersion()).toBe(pkgVersion);
  });

  it('reports a missing CLI without failing', async () => {
    const app = createApp({ root: await tempDir(), recordRecent: false, claudeCheck: () => false });
    expect(((await (await app.request(`${BASE}/api/health`)).json()) as { claude: string }).claude).toBe('missing');
  });
});

describe('Body size limits', () => {
  it('Oversized file write', async () => {
    const root = await tempDir('ralph-limit-');
    await writeTree(root, { 'openspec/changes/demo/tasks.md': '- [ ] 1.1 A\n', 'openspec/changes/demo/notes.md': 'original' });
    const app = createApp({ root, recordRecent: false });
    const put = (content: string) =>
      app.request(`${BASE}/api/changes/demo/files`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'notes.md', content }) });
    const big = await put('x'.repeat(6 * 1024 * 1024));
    expect(big.status).toBe(413);
    expect(((await big.json()) as { error: string }).error).toBe('Request body too large (limit 5 MB)');
    expect(readFileSync(path.join(root, 'openspec/changes/demo/notes.md'), 'utf8')).toBe('original');
    // 2 MB is fine for change files…
    expect((await put('y'.repeat(2 * 1024 * 1024))).status).toBe(200);
  });

  it('other endpoints are limited to 1 MB', async () => {
    const app = createApp({ root: await tempDir(), recordRecent: false });
    const res = await app.request(`${BASE}/api/config`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ editor: 'x'.repeat(2 * 1024 * 1024) }) });
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toContain('limit 1 MB');
  });
});
