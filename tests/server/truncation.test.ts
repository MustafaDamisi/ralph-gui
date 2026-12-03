import { beforeAll, describe, expect, it } from 'vitest';
import { saveSession } from '../../src/core/review.js';
import { createApp, PAYLOAD_LIMIT_CHARS } from '../../src/server/app.js';
import { git, gitAvailable, initRepo, isolateGitConfig } from '../core/git-helpers.js';
import { tempDir, writeTree } from '../core/helpers.js';

const BASE = 'http://127.0.0.1:4317';

describe.skipIf(!gitAvailable)('Truncated payloads', () => {
  beforeAll(isolateGitConfig);

  it('Big diff truncated', async () => {
    const root = await initRepo({ 'a.txt': 'a\n' });
    const base = git(root, 'rev-parse', 'HEAD');
    await writeTree(root, { 'big.txt': `${'0123456789abcdef'.repeat(64)}\n`.repeat(3 * 1024) }); // ~3 MB
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'ralph: 1.1 Big');
    const commit = git(root, 'rev-parse', 'HEAD');
    await saveSession(root, {
      id: 's1',
      branch: 'main',
      baseBranch: 'main',
      baseCommit: base,
      status: 'pending',
      createdAt: '2026-12-03T00:00:00Z',
      tasks: [{ taskId: '1.1', title: 'Big', change: 'demo', commit, decision: 'pending' }],
    });
    const app = createApp({ root, recordRecent: false });
    const res = await app.request(`${BASE}/api/reviews/s1/tasks/1.1/diff`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { text: string; truncated?: boolean; fullUrl?: string };
    expect(body.truncated).toBe(true);
    expect(body.text.length).toBeLessThanOrEqual(PAYLOAD_LIMIT_CHARS);
    expect(body.fullUrl).toBe('/api/reviews/s1/tasks/1.1/diff?raw=1');
    const raw = await app.request(`${BASE}${body.fullUrl!}`);
    expect(raw.headers.get('content-disposition')).toContain('attachment');
    expect((await raw.text()).length).toBeGreaterThan(PAYLOAD_LIMIT_CHARS);
  }, 30_000);
});

describe('Truncated run logs and stream resume', () => {
  it('cuts a huge log and offers the raw file', async () => {
    const root = await tempDir('ralph-biglog-');
    const big = 'x'.repeat(100_000);
    const lines = [JSON.stringify({ type: 'run_started', kind: 'validate', runId: 'big', seq: 0, ts: 'x' })];
    for (let i = 1; i <= 30; i++) lines.push(JSON.stringify({ type: 'log', text: big, runId: 'big', seq: i, ts: 'x' }));
    await writeTree(root, { '.ralph/runs/big.jsonl': `${lines.join('\n')}\n` });
    const app = createApp({ root, recordRecent: false });
    const body = (await (await app.request(`${BASE}/api/runs/big/log`)).json()) as { events: unknown[]; truncated?: boolean; fullUrl?: string };
    expect(body.truncated).toBe(true);
    expect(body.events.length).toBeLessThan(31);
    expect(body.events.length).toBeGreaterThan(10);
    expect(body.fullUrl).toBe('/api/runs/big/log?raw=1');
    const raw = await app.request(`${BASE}/api/runs/big/log?raw=1`);
    expect((await raw.text()).trim().split('\n')).toHaveLength(31);
    // A small log is returned whole.
    await writeTree(root, { '.ralph/runs/small.jsonl': `${lines[0]}\n` });
    expect(await (await app.request(`${BASE}/api/runs/small/log`)).json()).toEqual({ events: [JSON.parse(lines[0]!)] });
  });

  it('the event stream resumes from ?from=', async () => {
    const root = await tempDir('ralph-from-');
    const app = createApp({ root, recordRecent: false, deps: { exec: async () => ({ exitCode: 0, output: 'ok' }) } });
    const { runId } = (await (await app.request(`${BASE}/api/validate`, { method: 'POST' })).json()) as { runId: string };
    const all = await (await app.request(`${BASE}/api/runs/${runId}/events`)).text();
    const fromTwo = await (await app.request(`${BASE}/api/runs/${runId}/events?from=2`)).text();
    const ids = (text: string): number[] => [...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
    expect(ids(all)[0]).toBe(0);
    expect(ids(fromTwo)[0]).toBe(2);
    expect(ids(fromTwo)).toEqual(ids(all).filter((i) => i >= 2));
  });
});
