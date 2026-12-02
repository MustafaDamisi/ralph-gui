import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { fakeSpawnClaude, resultLine } from '../fakes/fake-claude.js';
import { gitAvailable, initRepo, isolateGitConfig } from '../core/git-helpers.js';
import { tempDir, writeTree } from '../core/helpers.js';

const BASE = 'http://127.0.0.1:4317';
const TASKS = '- [ ] 1.1 A\n- [ ] 1.2 B\n';

beforeEach(async () => {
  process.env.RALPH_GUI_HOME = await tempDir('ralph-home-');
});

function client(root: string) {
  const claude = fakeSpawnClaude((_n, args) => ({ lines: [resultLine(0.1)], onSpawn: (_a, cwd) => writeTree(cwd, { [`f-${/## Task ([\d.]+)/.exec(args[1]!)?.[1]}.txt`]: 'x' }) }));
  const app = createApp({ root, deps: { spawnClaude: claude.spawnClaude, exec: async () => ({ exitCode: 0, output: '' }) } });
  const req = (p: string, init?: RequestInit) => app.request(`${BASE}${p}`, init);
  const post = (p: string, body: unknown) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { app, req, post };
}

describe('Agents on implement runs', () => {
  it('Invalid agents: 400', async () => {
    const root = await tempDir('ralph-par-');
    await writeTree(root, { 'openspec/changes/demo/tasks.md': TASKS });
    const { post, app } = client(root);
    for (const agents of [5, 1.5, 0, '2']) {
      expect((await post('/api/runs', { change: 'demo', taskIds: ['1.1'], mode: 'single', agents })).status).toBe(400);
    }
    expect(app.state.activeRun).toBeUndefined();
  });

  it('Parallel needs git: 400 mentioning branch isolation', async () => {
    const root = await tempDir('ralph-par-');
    await writeTree(root, { 'openspec/changes/demo/tasks.md': TASKS });
    const res = await client(root).post('/api/runs', { change: 'demo', taskIds: ['1.1'], mode: 'single', agents: 2 });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('branch isolation');
  });
});

describe.skipIf(!gitAvailable)('Agents on implement runs (git)', () => {
  beforeAll(isolateGitConfig);

  it('happy path with two agents completes', async () => {
    const root = await initRepo({ 'openspec/changes/demo/tasks.md': TASKS });
    const { post, req } = client(root);
    const res = await post('/api/runs', { change: 'demo', taskIds: ['1.1', '1.2'], mode: 'single', agents: 2 });
    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as { runId: string };
    const text = await (await req(`/api/runs/${runId}/events`)).text();
    expect(text).toContain('"agents":2');
    expect(text).toMatch(/"type":"run_finished","status":"completed"/);
  });
});
