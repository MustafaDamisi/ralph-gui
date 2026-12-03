import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { HistoryInfo, RunSummary } from '../../web/src/api.js';
import { HistoryScreen } from '../../web/src/screens/HistoryScreen.js';
import { makeApi } from './helpers.js';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const RUN: RunSummary = {
  id: 'r1',
  kind: 'implement',
  mode: 'loop',
  change: 'demo',
  model: 'sonnet',
  status: 'completed',
  startedAt: '2026-12-01T10:00:00Z',
  finishedAt: '2026-12-01T10:05:00Z',
  durationMs: 300_000,
  totalCostUsd: 0.95,
  tasks: { done: 2, failed: 1, blocked: 0, stopped: 0 },
  tasksBreakdown: [
    { taskId: '1.1', title: 'Parse input', status: 'done', attempts: 1, costUsd: 0.3, durationMs: 59_000, inputTokens: 1000, outputTokens: 200 },
    { taskId: '1.2', title: 'Add filters', status: 'done', attempts: 3, costUsd: 0.4, durationMs: 239_000 },
  ],
  validatorFailures: 1,
};

const HISTORY: HistoryInfo = { runs: [RUN], totals: { today: 0, last7Days: 0.95, allTime: 0.95 }, totalCount: 1, matchCostUsd: 0.95 };
const STATS = { totalRuns: 1, successRate: 1, avgCostPerTask: 0.475, avgDurationMs: 300_000, totalCostUsd: 0.95, byModel: { sonnet: { runs: 1, costUsd: 0.95 } }, byChange: { demo: { runs: 1, costUsd: 0.95 } }, byStatus: { completed: 1 } };
const LOG = {
  events: [
    { type: 'run_started', kind: 'implement', runId: 'r1', seq: 0, ts: '' },
    { type: 'validator_result', id: 'test', command: 'npm run test', passed: false, output: '…(output truncated)\nFAIL x', durationMs: 5, taskId: '1.2', runId: 'r1', seq: 1, ts: '' },
    { type: 'review_result', taskId: '1.1', attempt: 1, verdict: 'approve', summary: 'Implements the scenario.', findings: [], costUsd: 0.05, totalCostUsd: 0.35, runId: 'r1', seq: 2, ts: '' },
    { type: 'log', text: 'hello from r1', runId: 'r1', seq: 3, ts: '' },
  ],
};

/** Routes every /api/history?… URL to the same answer. */
function setup(extra: Record<string, unknown> = {}, history: HistoryInfo = HISTORY) {
  const ctx = makeApi({ 'GET /api/runs/r1/log': LOG, 'GET /api/history/stats': STATS, ...extra });
  const base = ctx.fetch.getMockImplementation()!;
  ctx.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/history' || url.startsWith('/api/history?')) return new Response(JSON.stringify(history), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (url.startsWith('/api/history/stats')) return new Response(JSON.stringify(STATS), { status: 200, headers: { 'Content-Type': 'application/json' } });
    return base(url, init);
  });
  render(<HistoryScreen api={ctx.api} visible root="/repos/demo" />);
  return ctx;
}

const historyUrls = (fetch: ReturnType<typeof makeApi>['fetch']): string[] => fetch.mock.calls.map(([u]) => u as string).filter((u) => u === '/api/history' || u.startsWith('/api/history?'));

describe('History search and detail', () => {
  it('Filters call the API', async () => {
    const { fetch } = setup();
    await screen.findByTestId('run-r1');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search runs' }), 'landing');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'blocked');
    await waitFor(() => {
      const last = historyUrls(fetch).at(-1)!;
      expect(last).toContain('q=landing');
      expect(last).toContain('status=blocked');
    });
    // Remembered per repo.
    expect(JSON.parse(localStorage.getItem('ralph.history./repos/demo')!).filters).toMatchObject({ q: 'landing', status: 'blocked' });
  });

  it('sorts by cost and pages', async () => {
    const many: HistoryInfo = { ...HISTORY, totalCount: 120 };
    const { fetch } = setup({}, many);
    await screen.findByTestId('run-r1');
    expect(screen.getByText('Showing 1–1 of 120')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Sort by Cost' }));
    await waitFor(() => expect(historyUrls(fetch).at(-1)).toContain('sort=cost%3Adesc'));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(historyUrls(fetch).at(-1)).toContain('offset=50'));
  });

  it('Detail shows the breakdown', async () => {
    setup();
    await userEvent.click(within(await screen.findByTestId('run-r1')).getByRole('button', { name: 'Show run r1' }));
    const table = await screen.findByRole('table', { name: 'Task breakdown' });
    const row = within(table).getByText('1.2').closest('tr')!;
    expect(within(row).getByText('$0.40')).toBeTruthy();
    expect(within(row).getByText('3')).toBeTruthy();
    expect(within(table).getByText('1000 in / 200 out')).toBeTruthy();
    expect(await screen.findByText('Output truncated')).toBeTruthy();
    expect(screen.getByText(/Implements the scenario\./)).toBeTruthy();
    expect((await screen.findByRole('log')).textContent).toContain('hello from r1');
    expect(screen.getByText(/Success rate/)).toBeTruthy();
    expect(screen.getByText('100%')).toBeTruthy();
  });

  it('Delete asks first, then calls the API', async () => {
    const { fetch } = setup({ 'DELETE /api/runs/r1': { ok: true } });
    await userEvent.click(within(await screen.findByTestId('run-r1')).getByRole('button', { name: 'Show run r1' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete run' }));
    expect(fetch.mock.calls.some(([u, i]) => u === '/api/runs/r1' && i?.method === 'DELETE')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => expect(fetch.mock.calls.some(([u, i]) => u === '/api/runs/r1' && i?.method === 'DELETE')).toBe(true));
  });

  it('Export links carry the current filter', async () => {
    setup();
    await screen.findByTestId('run-r1');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Change' }), 'demo');
    await waitFor(() => expect(screen.getByRole('link', { name: 'Export CSV' }).getAttribute('href')).toBe('/api/history/export?change=demo&format=csv'));
    expect(screen.getByText('This change')).toBeTruthy();
  });

  it('Empty states', async () => {
    localStorage.setItem('ralph.history./repos/demo', JSON.stringify({ filters: { status: 'blocked' } }));
    setup({}, { runs: [], totals: { today: 0, last7Days: 0, allTime: 0 }, totalCount: 0, matchCostUsd: 0 });
    expect(await screen.findByText(/No runs match these filters/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('No runs yet.')).toBeTruthy();
  });
});
