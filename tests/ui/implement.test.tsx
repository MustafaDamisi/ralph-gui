import { act, cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_LOG_LINES, initialRunState, reduceRunEvent } from '../../web/src/runState.js';
import { ImplementScreen } from '../../web/src/screens/ImplementScreen.js';
import { DEMO_CHANGE, FakeEventSource, errorResponse, makeApi, workspace } from './helpers.js';

afterEach(cleanup);

function setup() {
  const ctx = makeApi({
    'GET /api/changes/demo': DEMO_CHANGE,
    'POST /api/runs': { runId: 'r1' },
    'POST /api/runs/r1/stop': { ok: true },
  });
  render(<ImplementScreen api={ctx.api} change="demo" config={workspace().config} />);
  return ctx;
}

describe('Implement screen with mode switch', () => {
  it('lists tasks with open ones pre-selected and Single pass as default', async () => {
    setup();
    expect(await screen.findByTestId('task-1.1')).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Select 1.1' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('checkbox', { name: 'Select 1.2' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('radio', { name: 'Single pass' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('radio', { name: 'Loop until green' }) as HTMLInputElement).checked).toBe(false);
  });

  it('Loop selected: posts the selected task ids and mode', async () => {
    const { fetch } = setup();
    await screen.findByTestId('task-1.1');
    await userEvent.click(screen.getByRole('radio', { name: 'Loop until green' }));
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(fetch).toHaveBeenCalledWith(
      '/api/runs',
      expect.objectContaining({ method: 'POST', body: '{"change":"demo","taskIds":["1.1","1.2"],"mode":"loop"}' }),
    );
  });

  it('only sends selected tasks', async () => {
    const { fetch } = setup();
    await screen.findByTestId('task-1.1');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select 1.1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(fetch).toHaveBeenCalledWith('/api/runs', expect.objectContaining({ body: '{"change":"demo","taskIds":["1.2"],"mode":"single"}' }));
  });

  it('Running state: Run disabled, Stop visible and calls the stop endpoint', async () => {
    const { fetch } = setup();
    await screen.findByTestId('task-1.1');
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(true);
    const stop = screen.getByRole('button', { name: 'Stop' });
    await userEvent.click(stop);
    await userEvent.click(screen.getByRole('button', { name: 'Yes, stop' }));
    expect(fetch).toHaveBeenCalledWith('/api/runs/r1/stop', expect.objectContaining({ method: 'POST' }));
    expect(FakeEventSource.last().url).toBe('/api/runs/r1/events');
  });
});

describe('Live output', () => {
  it('Status updates, logs, attempt and cost', async () => {
    setup();
    await screen.findByTestId('task-1.1');
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    const es = FakeEventSource.last();
    act(() => {
      es.emit({ type: 'run_started', kind: 'implement', mode: 'single' });
      es.emit({ type: 'task_started', taskId: '1.1', title: 'First' });
    });
    expect(within(screen.getByTestId('task-1.1')).getByText('running')).toBeTruthy();
    act(() => {
      es.emit({ type: 'attempt_started', taskId: '1.1', attempt: 1 });
      es.emit({ type: 'log', text: 'Editing src/index.ts' });
      es.emit({ type: 'attempt_finished', taskId: '1.1', attempt: 1, costUsd: 0.42, totalCostUsd: 0.42, exitCode: 0, isError: false });
      es.emit({ type: 'task_finished', taskId: '1.1', status: 'done', attempts: 1 });
    });
    expect(within(screen.getByTestId('task-1.1')).getByText('done')).toBeTruthy();
    expect(screen.getByRole('log').textContent).toContain('Editing src/index.ts');
    expect(screen.getByText('$0.42')).toBeTruthy();
    expect(screen.getByText('Attempt').nextElementSibling?.textContent).toBe('1');

    act(() => es.emit({ type: 'run_finished', status: 'completed', totalCostUsd: 0.42 }));
    expect(es.closed).toBe(true);
    expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  it('caps the log at 5000 lines', () => {
    let state = initialRunState;
    for (let i = 0; i < MAX_LOG_LINES + 50; i++) {
      state = reduceRunEvent(state, { type: 'log', text: `line ${i}`, runId: 'r', seq: i, ts: '' });
    }
    expect(state.logs).toHaveLength(MAX_LOG_LINES);
    expect(state.logs.at(-1)).toBe(`line ${MAX_LOG_LINES + 49}`);
  });
});

describe('Isolation status on the Implement tab', () => {
  it('shows the server message when a run is refused for a dirty tree', async () => {
    const message = 'The working tree has uncommitted changes (src/a.ts); commit or stash them first so every task can be undone.';
    const { api } = makeApi({
      'GET /api/changes/demo': DEMO_CHANGE,
      'POST /api/runs': () => errorResponse(400, { error: message }),
    });
    render(<ImplementScreen api={api} change="demo" config={workspace().config} />);
    await screen.findByTestId('task-1.1');
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(FakeEventSource.instances).toHaveLength(0);
  });
});
