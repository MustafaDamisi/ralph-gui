import { act, cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlanScreen } from '../../web/src/screens/PlanScreen.js';
import { DEMO_CHANGE, FakeEventSource, makeApi } from './helpers.js';

afterEach(cleanup);

describe('Plan screen', () => {
  it('Create plan request', async () => {
    const { api, fetch } = makeApi({ 'POST /api/plan': { runId: 'r1' } });
    render(<PlanScreen api={api} change={undefined} onChangeCreated={() => undefined} />);
    expect((screen.getByRole('button', { name: 'Create plan' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByRole('textbox', { name: 'Idea' }), 'add dark mode');
    await userEvent.click(screen.getByRole('button', { name: 'Create plan' }));
    expect(fetch).toHaveBeenCalledWith('/api/plan', expect.objectContaining({ method: 'POST', body: '{"idea":"add dark mode"}' }));
  });

  it('selects the new change after the run and shows editable files with Save', async () => {
    const { api, fetch } = makeApi({
      'POST /api/plan': { runId: 'r1' },
      'GET /api/changes/demo': DEMO_CHANGE,
      'PUT /api/changes/demo/files': { ok: true },
    });
    const onChangeCreated = vi.fn();
    const { rerender } = render(<PlanScreen api={api} change={undefined} onChangeCreated={onChangeCreated} />);
    await userEvent.type(screen.getByRole('textbox', { name: 'Idea' }), 'add dark mode');
    await userEvent.click(screen.getByRole('button', { name: 'Create plan' }));
    act(() => {
      FakeEventSource.last().emit({ type: 'run_started', kind: 'plan' });
      FakeEventSource.last().emit({ type: 'run_finished', status: 'completed', totalCostUsd: 0.3, newChanges: ['demo'] });
    });
    expect(onChangeCreated).toHaveBeenCalledWith('demo');

    // The App responds by selecting the new change.
    rerender(<PlanScreen api={api} change="demo" onChangeCreated={onChangeCreated} />);
    const proposal = (await screen.findByRole('textbox', { name: 'proposal.md' })) as HTMLTextAreaElement;
    expect(proposal.value).toBe('# Proposal');
    expect(screen.getByRole('textbox', { name: 'specs/ui/spec.md' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'tasks.md' })).toBeTruthy();

    await userEvent.type(proposal, '!');
    await userEvent.click(screen.getByRole('button', { name: 'Save proposal.md' }));
    expect(fetch).toHaveBeenCalledWith(
      '/api/changes/demo/files',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ path: 'proposal.md', content: '# Proposal!' }) }),
    );
  });
});
