import { describe, expect, it } from 'vitest';
import type { RunEventBody } from '../../src/core/events.js';
import { costTotals, readHistory, readRunLog, type RunSummary } from '../../src/core/history.js';
import { tempDir, writeTree } from './helpers.js';

function line(body: RunEventBody, ts: string, seq: number, runId = 'r'): string {
  return JSON.stringify({ ...body, runId, seq, ts });
}

async function logs(files: Record<string, string[]>): Promise<string> {
  const root = await tempDir('ralph-history-');
  const tree: Record<string, string> = {};
  for (const [id, lines] of Object.entries(files)) tree[`.ralph/runs/${id}.jsonl`] = `${lines.join('\n')}\n`;
  await writeTree(root, tree);
  return root;
}

describe('Run summaries', () => {
  it('Summary of a finished run', async () => {
    const root = await logs({
      r1: [
        line({ type: 'run_started', kind: 'implement', mode: 'loop', change: 'demo' }, '2026-12-01T10:00:00.000Z', 0),
        line({ type: 'task_finished', taskId: '1.1', status: 'done', attempts: 1 }, '2026-12-01T10:01:00.000Z', 1),
        line({ type: 'task_finished', taskId: '1.2', status: 'blocked', attempts: 5 }, '2026-12-01T10:02:00.000Z', 2),
        line({ type: 'run_finished', status: 'blocked', totalCostUsd: 1.25 }, '2026-12-01T10:02:30.000Z', 3),
      ],
    });
    const { runs } = await readHistory(root);
    expect(runs).toEqual([
      {
        id: 'r1',
        kind: 'implement',
        mode: 'loop',
        change: 'demo',
        status: 'blocked',
        startedAt: '2026-12-01T10:00:00.000Z',
        finishedAt: '2026-12-01T10:02:30.000Z',
        durationMs: 150000,
        totalCostUsd: 1.25,
        tasks: { done: 1, failed: 0, blocked: 1, stopped: 0 },
        tasksBreakdown: [
          { taskId: '1.1', title: '', status: 'done', attempts: 1, costUsd: 0 },
          { taskId: '1.2', title: '', status: 'blocked', attempts: 5, costUsd: 0 },
        ],
        validatorFailures: 0,
      },
    ]);
  });

  it('Incomplete and corrupt logs; newest first; active run is running', async () => {
    const root = await logs({
      open: [line({ type: 'run_started', kind: 'validate' }, '2026-12-01T09:00:00.000Z', 0)],
      messy: ['not json', line({ type: 'run_started', kind: 'plan' }, '2026-12-01T11:00:00.000Z', 0), line({ type: 'run_finished', status: 'completed', totalCostUsd: 0.5 }, '2026-12-01T11:01:00.000Z', 1)],
      nostart: [line({ type: 'log', text: 'x' }, '2026-12-01T12:00:00.000Z', 0)],
      live: [line({ type: 'run_started', kind: 'implement' }, '2026-12-01T08:00:00.000Z', 0)],
    });
    const { runs } = await readHistory(root, { activeRunId: 'live' });
    expect(runs.map((r) => [r.id, r.status])).toEqual([
      ['messy', 'completed'],
      ['open', 'incomplete'],
      ['live', 'running'],
    ]);
  });

  it('no runs folder → empty history', async () => {
    expect(await readHistory(await tempDir())).toEqual({ runs: [], totals: { today: 0, last7Days: 0, allTime: 0 } });
  });
});

describe('Cost totals', () => {
  it('Totals by age (local calendar days)', () => {
    const now = new Date(2026, 11, 10, 12, 0, 0);
    const at = (daysAgo: number) => new Date(2026, 11, 10 - daysAgo, 9, 0, 0).toISOString();
    const runs = [
      { startedAt: at(0), totalCostUsd: 1 },
      { startedAt: at(3), totalCostUsd: 2 },
      { startedAt: at(10), totalCostUsd: 4 },
    ] as RunSummary[];
    expect(costTotals(runs, now)).toEqual({ today: 1, last7Days: 3, allTime: 7 });
  });

  it('day 6 is inside the 7-day window, day 7 is not', () => {
    const now = new Date(2026, 11, 10, 0, 30, 0);
    const runs = [
      { startedAt: new Date(2026, 11, 4, 0, 1).toISOString(), totalCostUsd: 1 },
      { startedAt: new Date(2026, 11, 3, 23, 59).toISOString(), totalCostUsd: 10 },
    ] as RunSummary[];
    expect(costTotals(runs, now).last7Days).toBe(1);
  });
});

describe('Run log replay', () => {
  it('Replay: all events in order', async () => {
    const lines = [line({ type: 'run_started', kind: 'validate' }, '2026-12-01T10:00:00.000Z', 0)];
    for (let i = 1; i <= 10; i++) lines.push(line({ type: 'log', text: `l${i}` }, '2026-12-01T10:00:01.000Z', i));
    lines.push(line({ type: 'run_finished', status: 'completed', totalCostUsd: 0 }, '2026-12-01T10:00:02.000Z', 11));
    const root = await logs({ r: lines });
    const events = await readRunLog(root, 'r');
    expect(events).toHaveLength(12);
    expect(events[0]!.type).toBe('run_started');
    expect(events.at(-1)!.type).toBe('run_finished');
    expect(events.map((e) => e.seq)).toEqual([...Array(12).keys()]);
  });

  it('Unsafe or unknown id: not found', async () => {
    const root = await logs({});
    await expect(readRunLog(root, '../../secrets')).rejects.toThrow(/not found/);
    await expect(readRunLog(root, 'nope')).rejects.toThrow(/not found/);
  });
});

describe('History model', () => {
  it('History shows the model', async () => {
    const root = await logs({
      r1: [line({ type: 'run_started', kind: 'implement', model: 'haiku' }, '2026-12-01T10:00:00.000Z', 0), line({ type: 'run_finished', status: 'completed', totalCostUsd: 0 }, '2026-12-01T10:00:01.000Z', 1)],
    });
    expect((await readHistory(root)).runs[0]!.model).toBe('haiku');
  });
});
