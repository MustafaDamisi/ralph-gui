import { act, cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { ArchiveDialog } from '../../web/src/components/ArchiveDialog.js';
import { PlanScreen } from '../../web/src/screens/PlanScreen.js';
import { DEMO_CHANGE, FakeEventSource, makeApi } from './helpers.js';

afterEach(cleanup);

describe('Plan and archive previews', () => {
  it('Archive preview listed', async () => {
    const { api } = makeApi({ 'GET /api/changes/demo': DEMO_CHANGE, 'POST /api/changes/demo/archive/preview': { log: ['api: ADDED Pause and resume endpoints'] } });
    render(<ArchiveDialog api={api} change="demo" onClose={() => undefined} onArchived={() => undefined} />);
    const list = await screen.findByRole('list', { name: 'Spec changes' });
    expect(within(list).getByText('api: ADDED Pause and resume endpoints')).toBeTruthy();
    // Listed above the Archive button.
    const button = screen.getByRole('button', { name: 'Archive' });
    expect(list.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows why the merge would fail', async () => {
    const { api } = makeApi({ 'GET /api/changes/demo': DEMO_CHANGE, 'POST /api/changes/demo/archive/preview': { log: [], error: 'api: MODIFIED requirement not found: X' } });
    render(<ArchiveDialog api={api} change="demo" onClose={() => undefined} onArchived={() => undefined} />);
    expect(await screen.findByText(/MODIFIED requirement not found/)).toBeTruthy();
  });

  it('plan summary: task count, spec files and an Open in editor button (never opened by itself)', async () => {
    const { api, fetch } = makeApi({
      'POST /api/plan': { runId: 'p1' },
      'GET /api/changes/demo': { ...DEMO_CHANGE, proposal: '# Proposal: demo\n\n## Why\nUsers need X.\n' },
      'POST /api/open': { ok: true },
    });
    render(<PlanScreen api={api} change={undefined} root="/r" onChangeCreated={() => undefined} />);
    await userEvent.type(screen.getByRole('textbox'), 'Build X');
    await userEvent.click(screen.getByRole('button', { name: 'Create plan' }));
    const es = FakeEventSource.last();
    act(() => {
      es.emit({ type: 'run_started', kind: 'plan' });
      es.emit({ type: 'run_finished', status: 'completed', totalCostUsd: 0.2, newChanges: ['demo'] });
    });
    const summary = await screen.findByRole('region', { name: 'Plan summary demo' });
    expect(summary.textContent).toContain('2 tasks');
    expect(summary.textContent).toContain('specs/ui/spec.md');
    expect(summary.textContent).toContain('Users need X.');
    expect(fetch.mock.calls.some(([u]) => u === '/api/open')).toBe(false);
    await userEvent.click(within(summary).getByRole('button', { name: 'Open in editor' }));
    expect(fetch).toHaveBeenCalledWith('/api/open', expect.objectContaining({ body: '{"target":"editor"}' }));
  });
});
