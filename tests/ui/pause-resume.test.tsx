import { act, cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Overview, ResumableRun } from '../../web/src/api.js';
import { ImplementScreen } from '../../web/src/screens/ImplementScreen.js';
import { OverviewScreen } from '../../web/src/screens/OverviewScreen.js';
import { DEMO_CHANGE, FakeEventSource, makeApi, workspace } from './helpers.js';

afterEach(cleanup);

const PAUSED: ResumableRun = {
  runId: 'r1',
  status: 'paused',
  change: 'demo',
  mode: 'loop',
  agents: 1,
  totalCostUsd: 1.2,
  remainingBudgetUsd: 3.8,
  updatedAt: '2026-12-03T10:00:00.000Z',
  unfinished: [{ taskId: '1.2', attemptsLeft: 2 }],
};

function pill(taskId: string): string {
  return within(screen.getByTestId(`task-${taskId}`)).getByText(/^(open|running|done|stopped|failed)/).textContent ?? '';
}

describe('Pause and resume controls', () => {
  it('Pause then resume', async () => {
    let resumable: ResumableRun[] = [];
    const { api, fetch } = makeApi({
      'GET /api/changes/demo': DEMO_CHANGE,
      'GET /api/runs/resumable': () => resumable,
      'POST /api/runs': { runId: 'r1' },
      'POST /api/runs/r1/pause': { id: 'r1', status: 'pausing' },
      'POST /api/runs/r1/resume': { runId: 'r1' },
    });
    render(<ImplementScreen api={api} change="demo" config={workspace().config} />);
    await screen.findByTestId('task-1.1');
    await userEvent.click(screen.getByRole('radio', { name: 'Loop until green' }));
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    const first = FakeEventSource.last();
    act(() => {
      first.emit({ type: 'run_started', kind: 'implement', mode: 'loop' });
      first.emit({ type: 'task_started', taskId: '1.1', title: 'First' });
      first.emit({ type: 'task_finished', taskId: '1.1', status: 'done', attempts: 1 });
      first.emit({ type: 'task_started', taskId: '1.2', title: 'Second' });
    });

    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(fetch).toHaveBeenCalledWith('/api/runs/r1/pause', expect.objectContaining({ method: 'POST' }));
    expect(screen.getByText('Pausing after the current attempt…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pause now' })).toBeTruthy();

    resumable = [PAUSED];
    act(() => {
      first.emit({ type: 'task_finished', taskId: '1.2', status: 'stopped', attempts: 1 });
      first.emit({ type: 'run_paused', status: 'paused', totalCostUsd: 1.2 });
    });
    expect(first.closed).toBe(true);
    expect(await screen.findByText(/Run of demo is paused/)).toBeTruthy();
    expect(screen.getByText(/\$3\.80 of the budget left/)).toBeTruthy();
    expect(screen.getByText(/1\.2: 2 attempts left/)).toBeTruthy();
    expect(screen.queryByText('Pausing after the current attempt…')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(fetch).toHaveBeenCalledWith('/api/runs/r1/resume', expect.objectContaining({ method: 'POST' }));
    const second = FakeEventSource.last();
    expect(second).not.toBe(first);
    act(() => second.emit({ type: 'run_resumed', status: 'running', change: 'demo', taskIds: ['1.1', '1.2'], mode: 'loop', agents: 1, budgetUsd: 5, totalCostUsd: 1.2, maxAttemptsPerTask: 3 }));
    expect(pill('1.1')).toBe('done');
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    expect(screen.getByText('$1.20')).toBeTruthy();
  });

  it('Stop asks, Pause does not', async () => {
    const { api, fetch } = makeApi({
      'GET /api/changes/demo': DEMO_CHANGE,
      'POST /api/runs': { runId: 'r1' },
      'POST /api/runs/r1/pause': { id: 'r1', status: 'pausing' },
      'POST /api/runs/r1/stop': { ok: true },
    });
    render(<ImplementScreen api={api} change="demo" config={workspace().config} />);
    await screen.findByTestId('task-1.1');
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    const stopCalls = () => fetch.mock.calls.filter(([url]) => url === '/api/runs/r1/stop').length;

    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(stopCalls()).toBe(0);
    expect(screen.getByText(/Stop the run\?/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(stopCalls()).toBe(0);

    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(fetch).toHaveBeenCalledWith('/api/runs/r1/pause', expect.objectContaining({ method: 'POST' }));

    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, stop' }));
    expect(stopCalls()).toBe(1);
  });

  it('Pause now sends now: true', async () => {
    const { api, fetch } = makeApi({
      'GET /api/changes/demo': DEMO_CHANGE,
      'POST /api/runs': { runId: 'r1' },
      'POST /api/runs/r1/pause': { id: 'r1', status: 'pausing' },
    });
    render(<ImplementScreen api={api} change="demo" config={workspace().config} />);
    await screen.findByTestId('task-1.1');
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await userEvent.click(screen.getByRole('button', { name: 'Pause now' }));
    expect(fetch).toHaveBeenLastCalledWith('/api/runs/r1/pause', expect.objectContaining({ body: '{"now":true}' }));
  });
});

describe('Overview banner', () => {
  const OVERVIEW: Overview = { root: '/repos/demo', git: null, changes: [], pendingReview: null, recentRuns: [], language: 'unknown' };

  it('Interrupted banner', async () => {
    const onResumed = vi.fn();
    const { api, fetch } = makeApi({
      'GET /api/overview': OVERVIEW,
      'GET /api/runs/resumable': [{ ...PAUSED, status: 'interrupted' }],
      'POST /api/runs/r1/resume': { runId: 'r1' },
      'POST /api/runs/r1/discard': { ok: true },
    });
    render(<OverviewScreen api={api} visible onOpenChange={() => undefined} onGoToReview={() => undefined} onChanged={() => undefined} onResumed={onResumed} />);
    const banner = await screen.findByRole('status');
    expect(banner.textContent).toContain('interrupted');
    expect(banner.textContent).toContain('demo');
    expect(banner.textContent).toContain('$3.80');
    expect(within(banner).getByRole('button', { name: 'Resume' })).toBeTruthy();

    // Discard asks first.
    await userEvent.click(within(banner).getByRole('button', { name: 'Discard' }));
    expect(fetch.mock.calls.some(([url]) => url === '/api/runs/r1/discard')).toBe(false);
    await userEvent.click(within(banner).getByRole('button', { name: 'Cancel' }));

    await userEvent.click(within(banner).getByRole('button', { name: 'Resume' }));
    expect(fetch).toHaveBeenCalledWith('/api/runs/r1/resume', expect.objectContaining({ method: 'POST' }));
    expect(onResumed).toHaveBeenCalledWith('r1', 'demo');
  });
});
