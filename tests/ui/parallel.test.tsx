import { act, cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ImplementScreen } from '../../web/src/screens/ImplementScreen.js';
import { DEMO_CHANGE, FakeEventSource, makeApi, workspace } from './helpers.js';

afterEach(cleanup);
beforeEach(() => localStorage.clear());

function setup(isolation: 'branch' | 'none' = 'branch') {
  const ctx = makeApi({ 'GET /api/changes/demo': DEMO_CHANGE, 'POST /api/runs': { runId: 'r1' } });
  render(<ImplementScreen api={ctx.api} change="demo" config={workspace().config} isolation={isolation} />);
  return ctx;
}

describe('Parallel agents on Implement', () => {
  it('Two agents requested', async () => {
    const { fetch } = setup();
    await screen.findByTestId('task-1.1');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /Agents/ }), '2');
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(fetch).toHaveBeenCalledWith('/api/runs', expect.objectContaining({ body: '{"change":"demo","taskIds":["1.1","1.2"],"mode":"single","agents":2}' }));
  });

  it('one agent sends no agents field', async () => {
    const { fetch } = setup();
    await screen.findByTestId('task-1.1');
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(fetch).toHaveBeenCalledWith('/api/runs', expect.objectContaining({ body: '{"change":"demo","taskIds":["1.1","1.2"],"mode":"single"}' }));
  });

  it('Filtered output with task prefixes', async () => {
    setup();
    await screen.findByTestId('task-1.1');
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    const es = FakeEventSource.last();
    act(() => {
      es.emit({ type: 'task_started', taskId: '1.1', title: 'First' });
      es.emit({ type: 'task_started', taskId: '1.2', title: 'Second' });
      es.emit({ type: 'log', text: 'from one', taskId: '1.1' });
      es.emit({ type: 'log', text: 'from two', taskId: '1.2' });
    });
    const log = screen.getByRole('log');
    expect(log.textContent).toContain('[1.1] from one');
    expect(log.textContent).toContain('[1.2] from two');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Show' }), '1.2');
    expect(screen.getByRole('log').textContent).toContain('[1.2] from two');
    expect(screen.getByRole('log').textContent).not.toContain('from one');
  });

  it('conflict status has its own pill', async () => {
    setup();
    await screen.findByTestId('task-1.1');
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    act(() => FakeEventSource.last().emit({ type: 'task_finished', taskId: '1.2', status: 'conflict', attempts: 1 }));
    expect(screen.getByText('conflict').className).toContain('pill-conflict');
  });

  it('Counter and waiting', async () => {
    setup();
    await screen.findByTestId('task-1.1');
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    const es = FakeEventSource.last();
    act(() => {
      es.emit({ type: 'run_started', kind: 'implement', mode: 'loop', agents: 2 });
      es.emit({ type: 'task_started', taskId: '1.1', title: 'First' });
      es.emit({ type: 'task_waiting', taskId: '1.2', reason: 'files: site/styles.css' });
    });
    expect(screen.getByText('Running: 1 of 2 agents')).toBeTruthy();
    const waiting = screen.getByText('waiting');
    expect(waiting.getAttribute('title')).toBe('files: site/styles.css');
    act(() => es.emit({ type: 'task_started', taskId: '1.2', title: 'Second' }));
    expect(screen.getByText('Running: 2 of 2 agents')).toBeTruthy();
    expect(screen.queryByText('waiting')).toBeNull();
  });

  it('Conflict retry line, conflict count and skipped pill', async () => {
    setup();
    await screen.findByTestId('task-1.1');
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    const es = FakeEventSource.last();
    act(() => {
      es.emit({ type: 'run_started', kind: 'implement', mode: 'loop', agents: 2 });
      es.emit({ type: 'task_started', taskId: '1.2', title: 'Second' });
      es.emit({ type: 'conflict_retry', taskId: '1.2', retry: 1, max: 3, files: ['a.txt'] });
      es.emit({ type: 'task_finished', taskId: '1.2', status: 'done', attempts: 1, conflicts: 1 });
      es.emit({ type: 'task_finished', taskId: '1.1', status: 'skipped', attempts: 0 });
    });
    expect(screen.getByRole('log').textContent).toContain('Resolving conflict for 1.2 (retry 1 of 3): a.txt');
    expect(screen.getByText(/done \(1 conflict\)/)).toBeTruthy();
    expect(screen.getByText('skipped').className).toContain('pill-skipped');
  });

  it('Disabled without branch isolation, with an explanation', async () => {
    setup('none');
    await screen.findByTestId('task-1.1');
    const select = screen.getByRole('combobox', { name: /Agents/ }) as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    expect(screen.getByText('needs git')).toBeTruthy();
  });
});
