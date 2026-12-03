import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { csvField, deleteRun, exportHistory, historyCsv, historyStats, queryHistory, readHistory, RunNotFoundError, summarize } from '../../src/core/history.js';
import type { RunEvent } from '../../src/core/events.js';
import { tempDir, writeTree } from './helpers.js';

const FIXTURE = readFileSync(path.join(process.cwd(), 'tests', 'fixtures', 'history-run.jsonl'), 'utf8');
const fixtureEvents = (): RunEvent[] => FIXTURE.trim().split('\n').map((l) => JSON.parse(l) as RunEvent);

/** One run log: run_started → (one task) → run_finished. */
function runLog(id: string, o: { change: string; model?: string; cost: number; startedAt: string; minutes?: number; status?: string; title?: string; kind?: string }): string {
  const start = Date.parse(o.startedAt);
  const end = new Date(start + (o.minutes ?? 1) * 60_000).toISOString();
  const lines = [
    { type: 'run_started', kind: o.kind ?? 'implement', mode: 'loop', change: o.change, ...(o.model ? { model: o.model } : {}), runId: id, seq: 0, ts: o.startedAt },
    { type: 'task_started', taskId: '1.1', title: o.title ?? 'A task', runId: id, seq: 1, ts: o.startedAt },
    { type: 'attempt_finished', taskId: '1.1', attempt: 1, costUsd: o.cost, totalCostUsd: o.cost, exitCode: 0, isError: false, runId: id, seq: 2, ts: end },
    { type: 'task_finished', taskId: '1.1', status: o.status === 'completed' || !o.status ? 'done' : 'failed', attempts: 1, runId: id, seq: 3, ts: end },
    { type: 'run_finished', status: o.status ?? 'completed', totalCostUsd: o.cost, runId: id, seq: 4, ts: end },
  ];
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

async function repoWith(runs: Record<string, string>): Promise<string> {
  const root = await tempDir('ralph-hist-');
  await writeTree(root, Object.fromEntries(Object.entries(runs).map(([id, text]) => [`.ralph/runs/${id}.jsonl`, text])));
  return root;
}

/** 12 runs: changes a/b alternate, models haiku/sonnet alternate in pairs, costs 0.1 … 1.2. */
async function twelveRuns(): Promise<string> {
  const runs: Record<string, string> = {};
  for (let i = 0; i < 12; i++) {
    const id = `run-${String(i).padStart(2, '0')}`;
    runs[id] = runLog(id, { change: i % 2 === 0 ? 'a' : 'b', model: Math.floor(i / 2) % 2 === 0 ? 'haiku' : 'sonnet', cost: (i + 1) / 10, startedAt: new Date(Date.UTC(2026, 10, 1 + i, 10)).toISOString(), title: i === 5 ? 'Fix the landing page' : 'A task' });
  }
  return repoWith(runs);
}

describe('Task breakdown', () => {
  it('Breakdown from the shared fixture', () => {
    const s = summarize('fx', fixtureEvents())!;
    expect(s.tasksBreakdown).toHaveLength(3);
    expect(s.tasksBreakdown.map((t) => [t.taskId, t.status, t.attempts])).toEqual([
      ['1.1', 'done', 1],
      ['1.2', 'done', 3],
      ['1.3', 'failed', 1],
    ]);
    const reviewerCost = fixtureEvents().reduce((n, e) => n + (e.type === 'review_result' ? e.costUsd : 0), 0);
    const taskCost = s.tasksBreakdown.reduce((n, t) => n + t.costUsd, 0);
    expect(taskCost).toBeCloseTo(s.totalCostUsd - reviewerCost, 6);
    expect(s.tasksBreakdown[1]).toMatchObject({ title: 'Add history filters, with a comma', costUsd: 0.4, inputTokens: 2400, outputTokens: 250, durationMs: 239_000 });
    expect(s.validatorFailures).toBe(fixtureEvents().filter((e) => e.type === 'validator_result' && !e.passed).length);
    expect(s.validatorFailures).toBe(3);
    // Run-level tokens include the reviewer calls.
    expect(s.inputTokens).toBe(1000 + 2400 + 500 + 800);
    expect(s.outputTokens).toBe(200 + 250 + 60 + 100);
  });

  it('leaves tokens out when no call reported them', () => {
    const s = summarize('x', fixtureEvents().map((e) => ({ ...e, inputTokens: undefined, outputTokens: undefined }) as RunEvent))!;
    expect(s).not.toHaveProperty('inputTokens');
    expect(s.tasksBreakdown[0]).not.toHaveProperty('inputTokens');
  });
});

describe('Filtered history', () => {
  it('Filter, sort, page', async () => {
    const root = await twelveRuns();
    const page = await queryHistory(root, { change: 'a', model: 'haiku', sort: { field: 'cost', dir: 'desc' }, limit: 2, offset: 2 });
    // change a = even i; haiku = i in {0,1,4,5,8,9} → a+haiku: i = 0, 4, 8 (costs 0.1, 0.5, 0.9).
    expect(page.totalCount).toBe(3);
    expect(page.runs.map((r) => r.id)).toEqual(['run-00']);
    const first = await queryHistory(root, { change: 'a', model: 'haiku', sort: { field: 'cost', dir: 'desc' }, limit: 2 });
    expect(first.runs.map((r) => r.totalCostUsd)).toEqual([0.9, 0.5]);
    for (const r of first.runs) expect(r).toMatchObject({ change: 'a', model: 'haiku' });
    expect(first.runs[0]!.tasksBreakdown).toHaveLength(1); // full summaries for the page
    expect(first.matchCostUsd).toBeCloseTo(1.5, 6);
  });

  it('defaults to newest first, 50 per page; q searches task titles; dates are inclusive', async () => {
    const root = await twelveRuns();
    const all = await queryHistory(root);
    expect(all.runs[0]!.id).toBe('run-11');
    expect(all.totalCount).toBe(12);
    expect((await queryHistory(root, { q: 'LANDING' })).runs.map((r) => r.id)).toEqual(['run-05']);
    expect((await queryHistory(root, { q: 'run-03' })).runs.map((r) => r.id)).toEqual(['run-03']);
    const day = new Date(Date.UTC(2026, 10, 3, 10));
    const local = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    expect((await queryHistory(root, { from: local, to: local })).runs.map((r) => r.id)).toEqual(['run-02']);
    expect((await queryHistory(root, { model: 'nope' })).totalCount).toBe(0);
    expect((await queryHistory(root, { kind: 'plan' })).totalCount).toBe(0);
    expect((await queryHistory(root, { sort: { field: 'startedAt', dir: 'asc' }, limit: 1 })).runs[0]!.id).toBe('run-00');
  });

  it('Fast enough', async () => {
    const runs: Record<string, string> = {};
    for (let i = 0; i < 200; i++) {
      const id = `r${String(i).padStart(3, '0')}`;
      runs[id] = runLog(id, { change: `c${i % 7}`, cost: 0.01 * i, startedAt: new Date(Date.UTC(2026, 0, 1) + i * 3_600_000).toISOString() });
    }
    const root = await repoWith(runs);
    const started = performance.now();
    const page = await queryHistory(root);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(page.runs).toHaveLength(50);
    expect(page.totalCount).toBe(200);
  });

  it('stats: success rate, average cost per task, groups', async () => {
    const root = await repoWith({
      a: runLog('a', { change: 'x', model: 'haiku', cost: 1, startedAt: '2026-11-01T10:00:00.000Z', minutes: 2 }),
      b: runLog('b', { change: 'x', model: 'sonnet', cost: 3, startedAt: '2026-11-02T10:00:00.000Z', minutes: 4, status: 'failed' }),
    });
    const stats = await historyStats(root);
    expect(stats).toMatchObject({ totalRuns: 2, successRate: 0.5, avgCostPerTask: 4, avgDurationMs: 180_000, totalCostUsd: 4 });
    expect(stats.byModel).toEqual({ haiku: { runs: 1, costUsd: 1 }, sonnet: { runs: 1, costUsd: 3 } });
    expect(stats.byChange).toEqual({ x: { runs: 2, costUsd: 4 } });
    expect(stats.byStatus).toEqual({ completed: 1, failed: 1 });
    expect((await historyStats(root, { model: 'haiku' })).totalRuns).toBe(1);
  });

  it('readHistory (used by Overview) still works', async () => {
    const root = await twelveRuns();
    const { runs } = await readHistory(root);
    expect(runs).toHaveLength(12);
  });
});

describe('Export and delete', () => {
  it('CSV rows', async () => {
    const root = await repoWith({ fx: FIXTURE });
    const csv = historyCsv(await exportHistory(root));
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe('runId,change,kind,model,status,startedAt,taskId,taskTitle,taskStatus,attempts,costUsd,inputTokens,outputTokens,durationMs');
    expect(lines).toHaveLength(1 + 3);
    expect(lines[2]).toContain('"Add history filters, with a comma"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('a\nb')).toBe('"a\nb"');
  });

  it('a run without tasks is one row with empty task columns', () => {
    const csv = historyCsv([{ id: 'v1', kind: 'validate', status: 'completed', startedAt: 'x', totalCostUsd: 0, tasks: { done: 0, failed: 0, blocked: 0, stopped: 0 }, tasksBreakdown: [], validatorFailures: 0 }]);
    expect(csv.split('\r\n')[1]).toBe('v1,,validate,default,completed,x,,,,,0,,,');
  });

  it('Delete only run files', async () => {
    const root = await repoWith({ fx: FIXTURE });
    await writeTree(root, { '.ralph/runs/fx.state.json': '{}', '.ralph/reviews/s1.json': '{"id":"s1"}' });
    await deleteRun(root, 'fx');
    expect(existsSync(path.join(root, '.ralph/runs/fx.jsonl'))).toBe(false);
    expect(existsSync(path.join(root, '.ralph/runs/fx.state.json'))).toBe(false);
    expect(existsSync(path.join(root, '.ralph/reviews/s1.json'))).toBe(true);
    await expect(deleteRun(root, 'fx')).rejects.toThrow(RunNotFoundError);
    await expect(deleteRun(root, '../x')).rejects.toThrow(RunNotFoundError);
  });
});
