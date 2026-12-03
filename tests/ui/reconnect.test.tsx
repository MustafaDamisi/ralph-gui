import { act, cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { RunDetail } from '../../web/src/components/RunDetail.js';
import { ImplementScreen } from '../../web/src/screens/ImplementScreen.js';
import { DEMO_CHANGE, FakeEventSource, makeApi, workspace } from './helpers.js';

afterEach(cleanup);

async function runningImplement() {
  const ctx = makeApi({ 'GET /api/changes/demo': DEMO_CHANGE, 'POST /api/runs': { runId: 'r1' } });
  render(<ImplementScreen api={ctx.api} change="demo" config={workspace().config} />);
  await screen.findByTestId('task-1.1');
  await userEvent.click(screen.getByRole('button', { name: 'Run' }));
  return ctx;
}

describe('Truncation and reconnect', () => {
  it('One automatic retry', async () => {
    await runningImplement();
    const first = FakeEventSource.last();
    act(() => {
      for (let i = 0; i <= 4; i++) first.emit({ type: 'log', text: `line ${i}` });
    });
    act(() => first.onerror?.({}));
    const second = FakeEventSource.last();
    expect(second).not.toBe(first);
    expect(first.closed).toBe(true);
    expect(second.url).toBe('/api/runs/r1/events?from=5');
    expect(screen.queryByText(/Connection lost/)).toBeNull();
  });

  it('Give up after one retry, then Reconnect', async () => {
    await runningImplement();
    const first = FakeEventSource.last();
    act(() => first.emit({ type: 'log', text: 'hello' }));
    act(() => first.onerror?.({}));
    const second = FakeEventSource.last();
    act(() => second.onerror?.({}));
    expect(screen.getByRole('alert').textContent).toContain('Connection lost');
    const before = FakeEventSource.instances.length;
    await userEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(FakeEventSource.instances.length).toBe(before + 1);
    expect(FakeEventSource.last().url).toBe('/api/runs/r1/events?from=1');
    expect(screen.queryByText(/Connection lost/)).toBeNull();
    expect(screen.getByRole('log').textContent).toContain('hello'); // earlier output kept
  });

  it('shows the truncation notice with the download link', async () => {
    const { api } = makeApi({ 'GET /api/runs/r1/log': { events: [{ type: 'run_started', kind: 'validate', runId: 'r1', seq: 0, ts: '' }], truncated: true, fullUrl: '/api/runs/r1/log?raw=1' } });
    const run = { id: 'r1', kind: 'validate' as const, status: 'completed' as const, startedAt: '2026-12-01T00:00:00Z', totalCostUsd: 0, tasks: { done: 0, failed: 0, blocked: 0, stopped: 0 }, tasksBreakdown: [], validatorFailures: 0 };
    render(<RunDetail api={api} run={run} onDeleted={() => undefined} />);
    const link = await screen.findByRole('link', { name: 'download the full log' });
    expect(link.getAttribute('href')).toBe('/api/runs/r1/log?raw=1');
    expect(screen.getByText(/Output truncated/)).toBeTruthy();
  });
});
