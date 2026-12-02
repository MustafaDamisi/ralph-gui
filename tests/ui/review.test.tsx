import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReviewInfo } from '../../web/src/api.js';
import { App } from '../../web/src/App.js';
import { ReviewScreen, diffLineClass } from '../../web/src/screens/ReviewScreen.js';
import { makeApi, workspace } from './helpers.js';

afterEach(cleanup);

function review(decisions: Array<'pending' | 'accepted' | 'rejected'>): ReviewInfo {
  return {
    id: 's1',
    branch: 'ralph/s1',
    baseBranch: 'main',
    baseCommit: 'base',
    status: 'pending',
    tasks: decisions.map((decision, i) => ({
      taskId: `1.${i + 1}`,
      title: `Task ${i + 1}`,
      change: 'demo',
      commit: `c${i + 1}`,
      decision,
      files: [{ path: `src/f${i + 1}.ts`, additions: 3, deletions: 1 }],
    })),
  };
}

const merge = () => screen.getByRole('button', { name: 'Merge into main' }) as HTMLButtonElement;

describe('Review tab', () => {
  it('Merge enabled only when all decided', async () => {
    const { api, fetch } = makeApi({
      'GET /api/reviews/s1': review(['accepted', 'pending']),
      'POST /api/reviews/s1/tasks/1.2/accept': review(['accepted', 'accepted']),
    });
    render(<ReviewScreen api={api} reviewId="s1" onChanged={() => undefined} onRetryStarted={() => undefined} />);
    const row = await screen.findByTestId('review-1.2');
    expect(within(row).getByText('src/f2.ts')).toBeTruthy();
    expect(within(row).getByText('+3')).toBeTruthy();
    expect(merge().disabled).toBe(true);
    await userEvent.click(within(row).getByRole('button', { name: 'Accept' }));
    expect(fetch).toHaveBeenCalledWith('/api/reviews/s1/tasks/1.2/accept', expect.objectContaining({ method: 'POST' }));
    expect(merge().disabled).toBe(false);
  });

  it('Diff rendered with add/del classes', async () => {
    const { api } = makeApi({
      'GET /api/reviews/s1': review(['pending']),
      'GET /api/reviews/s1/tasks/1.1/diff': { text: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n' },
    });
    render(<ReviewScreen api={api} reviewId="s1" onChanged={() => undefined} onRetryStarted={() => undefined} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Show diff for 1.1' }));
    expect((await screen.findByText('-a')).className).toContain('del');
    expect(screen.getByText('+b').className).toContain('add');
    expect(screen.getByText('+++ b/x').className).toContain('meta');
    expect(screen.getByText('@@ -1 +1 @@').className).toContain('hunk');
  });

  it('Retry with note posts note and mode, then hands the run to the app', async () => {
    const onRetryStarted = vi.fn();
    const { api, fetch } = makeApi({
      'GET /api/reviews/s1': review(['pending']),
      'POST /api/reviews/s1/tasks/1.1/retry': { runId: 'r9' },
    });
    render(<ReviewScreen api={api} reviewId="s1" onChanged={() => undefined} onRetryStarted={onRetryStarted} />);
    const row = await screen.findByTestId('review-1.1');
    await userEvent.click(within(row).getByRole('button', { name: 'Retry with note' }));
    await userEvent.type(within(row).getByRole('textbox', { name: 'Note for Claude' }), 'use a Map');
    await userEvent.click(within(row).getByRole('radio', { name: 'Loop until green' }));
    await userEvent.click(within(row).getByRole('button', { name: 'Start retry' }));
    expect(fetch).toHaveBeenCalledWith(
      '/api/reviews/s1/tasks/1.1/retry',
      expect.objectContaining({ method: 'POST', body: '{"note":"use a Map","mode":"loop"}' }),
    );
    expect(onRetryStarted).toHaveBeenCalledWith('r9');
  });

  it('Discard asks for confirmation in the page', async () => {
    const onChanged = vi.fn();
    const { api, fetch } = makeApi({ 'GET /api/reviews/s1': review(['pending']), 'POST /api/reviews/s1/discard': { ...review(['pending']), status: 'discarded' } });
    render(<ReviewScreen api={api} reviewId="s1" onChanged={onChanged} onRetryStarted={() => undefined} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Discard run' }));
    expect(fetch).not.toHaveBeenCalledWith('/api/reviews/s1/discard', expect.anything());
    await userEvent.click(screen.getByRole('button', { name: 'Yes, discard' }));
    expect(fetch).toHaveBeenCalledWith('/api/reviews/s1/discard', expect.objectContaining({ method: 'POST' }));
    expect(onChanged).toHaveBeenCalled();
  });

  it('shows conflict errors from the API', async () => {
    const { api } = makeApi({ 'GET /api/reviews/s1': review(['pending', 'pending']) });
    render(<ReviewScreen api={api} reviewId="s1" onChanged={() => undefined} onRetryStarted={() => undefined} />);
    const row = await screen.findByTestId('review-1.1');
    await userEvent.click(within(row).getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText(/no mock for POST/)).toBeTruthy();
  });

  it('Empty state', async () => {
    const { api } = makeApi({ 'GET /api/workspace': workspace({ pendingReview: null }), 'GET /api/changes/demo': { name: 'demo', proposal: null, tasksMd: '', tasks: [], specs: [] } });
    render(<App api={api} />);
    await userEvent.click(await screen.findByRole('tab', { name: 'Review' }));
    expect(screen.getByText(/Nothing to review/)).toBeTruthy();
  });

  it('classifies diff lines', () => {
    expect(['--- a', '+++ b', '@@ x', '+y', '-z', ' ctx'].map(diffLineClass)).toEqual(['meta', 'meta', 'hunk', 'add', 'del', 'ctx']);
  });
});

describe('Isolation status', () => {
  it('No-undo warning when isolation is none', async () => {
    const { api } = makeApi({ 'GET /api/workspace': workspace({ isolation: 'none' }), 'GET /api/changes/demo': { name: 'demo', proposal: null, tasksMd: '', tasks: [], specs: [] } });
    render(<App api={api} />);
    expect(await screen.findByText(/No undo/)).toBeTruthy();
  });

  it('shows the pending review branch', async () => {
    const { api } = makeApi({
      'GET /api/workspace': workspace({ isolation: 'branch', pendingReview: { id: 's1', branch: 'ralph/s1', baseBranch: 'main' } }),
      'GET /api/changes/demo': { name: 'demo', proposal: null, tasksMd: '', tasks: [], specs: [] },
      'GET /api/reviews/s1': review(['pending']),
    });
    render(<App api={api} />);
    expect(await screen.findByText(/review pending/)).toBeTruthy();
    expect(screen.queryByText(/No undo/)).toBeNull();
  });
});
