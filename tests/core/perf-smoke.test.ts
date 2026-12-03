import { describe, expect, it } from 'vitest';
import type { RunEvent } from '../../src/core/events.js';
import { summarize } from '../../src/core/history.js';
import { parseTasks } from '../../src/core/tasks-file.js';

/** Generated in memory: no files, no git. Each budget is 1 s. */
describe('Performance smoke', () => {
  it('parseTasks on 500 tasks', () => {
    const lines: string[] = ['# Tasks'];
    for (let s = 1; s <= 50; s++) {
      lines.push('', `## ${s}. Section ${s}`);
      for (let t = 1; t <= 10; t++) lines.push(`- [ ] ${s}.${t} Task ${s}.${t}`, `  - **Files:** src/f${s}-${t}.ts`, `  - **After:** ${s}.${Math.max(1, t - 1)}`);
    }
    const md = lines.join('\n');
    const started = performance.now();
    const tasks = parseTasks(md);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(tasks).toHaveLength(500);
    expect(tasks[499]!.files).toEqual(['src/f50-10.ts']);
  });

  it('summarize on 10,000 events', () => {
    const events: RunEvent[] = [{ type: 'run_started', kind: 'implement', mode: 'loop', change: 'big', runId: 'r', seq: 0, ts: '2026-12-01T00:00:00.000Z' }];
    let total = 0;
    for (let i = 1; events.length < 9_999; i++) {
      const taskId = `${Math.floor(i / 100) + 1}.${i % 100}`;
      total += 0.01;
      events.push(
        { type: 'task_started', taskId, title: `Task ${taskId}`, runId: 'r', seq: events.length, ts: '2026-12-01T00:00:01.000Z' },
        { type: 'attempt_finished', taskId, attempt: 1, costUsd: 0.01, totalCostUsd: total, exitCode: 0, isError: false, inputTokens: 100, runId: 'r', seq: events.length + 1, ts: '2026-12-01T00:00:02.000Z' },
        { type: 'task_finished', taskId, status: 'done', attempts: 1, runId: 'r', seq: events.length + 2, ts: '2026-12-01T00:00:03.000Z' },
      );
    }
    events.push({ type: 'run_finished', status: 'completed', totalCostUsd: total, runId: 'r', seq: events.length, ts: '2026-12-01T01:00:00.000Z' });
    expect(events.length).toBeGreaterThanOrEqual(10_000);
    const started = performance.now();
    const s = summarize('r', events)!;
    expect(performance.now() - started).toBeLessThan(1000);
    expect(s.status).toBe('completed');
    expect(s.tasksBreakdown.length).toBeGreaterThan(3000);
  });
});
