import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pruneRuns } from '../../src/core/history.js';
import { writeRunState, type RunState } from '../../src/core/run-state.js';
import { pruneWorktrees, worktreesDir } from '../../src/core/worktree.js';
import { createApp } from '../../src/server/app.js';
import { gitAvailable, initRepo, isolateGitConfig } from './git-helpers.js';
import { tempDir, writeTree } from './helpers.js';

const BASE = 'http://127.0.0.1:4317';
const DAY = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  process.env.RALPH_GUI_HOME = await tempDir('ralph-home-');
});

function state(runId: string, status: RunState['status']): RunState {
  return {
    runId,
    kind: 'implement',
    status,
    change: 'demo',
    taskIds: ['1.1'],
    mode: 'loop',
    agents: 2,
    configSnapshot: { runBudgetUsd: 5, maxAttemptsPerTask: 3, maxConflictRetries: 3, failFastValidators: true, validators: [], reviewer: 'off', allowedTools: [] },
    totalCostUsd: 0,
    taskStatus: {},
    attempts: {},
    conflicts: {},
    tasksHash: 'x',
    createdAt: 'x',
    updatedAt: 'x',
  };
}

/** A leftover worktree folder (not registered with git) with a linked node_modules. */
function leftover(root: string, name: string): string {
  const dir = path.join(worktreesDir(root), name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'a.txt'), 'x');
  symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  return dir;
}

describe.skipIf(!gitAvailable)('Orphan worktree pruning', () => {
  beforeAll(isolateGitConfig);

  it('Orphan removed, paused kept (at server start)', async () => {
    const root = await initRepo({ '.gitignore': 'node_modules/\n' });
    await writeTree(root, { 'node_modules/pkg/index.js': 'keep me' });
    const old = leftover(root, 'old-1.1');
    const paused = leftover(root, 'p-1.1');
    writeRunState(root, state('p', 'paused'));
    const app = createApp({ root, recordRecent: false });
    await app.state.startup;
    expect(existsSync(old)).toBe(false);
    expect(existsSync(paused)).toBe(true);
    expect(readFileSync(path.join(root, 'node_modules/pkg/index.js'), 'utf8')).toBe('keep me');
  });

  it('Prune via API', async () => {
    const root = await initRepo({ 'README.md': 'x' });
    await writeTree(root, { 'node_modules/pkg/index.js': 'x' });
    const app = createApp({ root, recordRecent: false });
    await app.state.startup;
    const orphan = leftover(root, 'gone-2.1');
    const res = await app.request(`${BASE}/api/worktrees/prune`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { removed: string[] }).removed).toEqual([orphan]);
    expect(existsSync(orphan)).toBe(false);
  });

  it('keeps the listed runs and returns nothing when there is no folder', async () => {
    const root = await initRepo({ 'README.md': 'x' });
    expect(await pruneWorktrees(root, { keepRunIds: [] })).toEqual([]);
  });
});

describe('Log retention', () => {
  async function runsRepo(now: number): Promise<string> {
    const root = await tempDir('ralph-retention-');
    const line = (id: string, ageDays: number) => `${JSON.stringify({ type: 'run_started', kind: 'implement', runId: id, seq: 0, ts: new Date(now - ageDays * DAY).toISOString() })}\n`;
    await writeTree(root, { '.ralph/runs/A.jsonl': line('A', 40), '.ralph/runs/B.jsonl': line('B', 40), '.ralph/runs/C.jsonl': line('C', 5) });
    writeRunState(root, state('A', 'finished'));
    writeRunState(root, state('B', 'paused'));
    return root;
  }

  it('Old runs pruned, paused kept', async () => {
    const now = Date.parse('2026-12-03T12:00:00Z');
    const root = await runsRepo(now);
    expect(await pruneRuns(root, 30, now)).toEqual(['A']);
    expect(existsSync(path.join(root, '.ralph/runs/A.jsonl'))).toBe(false);
    expect(existsSync(path.join(root, '.ralph/runs/A.state.json'))).toBe(false);
    expect(existsSync(path.join(root, '.ralph/runs/B.jsonl'))).toBe(true);
    expect(existsSync(path.join(root, '.ralph/runs/C.jsonl'))).toBe(true);
  });

  it('0 keeps everything; the API uses retentionDays from the config', async () => {
    const now = Date.now();
    const root = await runsRepo(now);
    expect(await pruneRuns(root, 0, now)).toEqual([]);
    await writeTree(root, { '.ralph/config.json': '{"retentionDays": 30}' });
    const app = createApp({ root, recordRecent: false });
    const body = (await (await app.request(`${BASE}/api/runs/prune`, { method: 'POST' })).json()) as { deleted: string[]; retentionDays: number };
    expect(body).toEqual({ deleted: ['A'], retentionDays: 30 });
  });
});
