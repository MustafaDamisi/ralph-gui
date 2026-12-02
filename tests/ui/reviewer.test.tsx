import { act, cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConfigInfo, ReviewInfo } from '../../web/src/api.js';
import { ImplementScreen } from '../../web/src/screens/ImplementScreen.js';
import { ReviewScreen } from '../../web/src/screens/ReviewScreen.js';
import { SettingsScreen } from '../../web/src/screens/SettingsScreen.js';
import { DEMO_CHANGE, FakeEventSource, makeApi, workspace } from './helpers.js';

afterEach(cleanup);
beforeEach(() => localStorage.clear());

describe('Reviewer in the UI', () => {
  it('Findings in the Review tab', async () => {
    const session: ReviewInfo = {
      id: 's1',
      branch: 'ralph/s1',
      baseBranch: 'main',
      baseCommit: 'b',
      status: 'pending',
      tasks: [
        {
          taskId: '1.1',
          title: 'First',
          change: 'demo',
          commit: 'c1',
          decision: 'pending',
          files: [],
          review: { verdict: 'changes_requested', summary: 's', findings: [{ severity: 'high', file: 'src/a.ts', line: 3, message: 'missing scenario X' }] },
        },
      ],
    };
    const { api } = makeApi({ 'GET /api/reviews/s1': session });
    render(<ReviewScreen api={api} reviewId="s1" onChanged={() => undefined} onRetryStarted={() => undefined} />);
    const row = await screen.findByTestId('review-1.1');
    expect(within(row).getByText('high')).toBeTruthy();
    expect(within(row).getByText('src/a.ts:3')).toBeTruthy();
    expect(within(row).getByText(/missing scenario X/)).toBeTruthy();
  });

  it('Review line in the log', async () => {
    const { api } = makeApi({ 'GET /api/changes/demo': DEMO_CHANGE, 'POST /api/runs': { runId: 'r1' } });
    render(<ImplementScreen api={api} change="demo" config={workspace().config} />);
    await screen.findByTestId('task-1.1');
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    act(() =>
      FakeEventSource.last().emit({
        type: 'review_result',
        taskId: '1.1',
        attempt: 2,
        verdict: 'changes_requested',
        summary: 's',
        findings: [
          { severity: 'high', message: 'a' },
          { severity: 'low', message: 'b' },
          { severity: 'low', message: 'c' },
        ],
        costUsd: 0.2,
        totalCostUsd: 0.7,
      }),
    );
    expect(screen.getByRole('log').textContent).toContain('Review 1.1 (attempt 2): changes requested, 1 high, 2 low');
    expect(screen.getByText('$0.70')).toBeTruthy();
  });

  it('Settings: picking Blocking saves only the reviewer', async () => {
    const config: ConfigInfo = {
      values: {},
      effective: workspace().config,
      defaults: { allowedTools: ['Read'], maxAttemptsPerTask: 5, runBudgetUsd: 5, checkpointCommits: false, isolation: 'branch', reviewer: 'off', editor: 'code' },
      detectedValidators: [],
      warnings: [],
    };
    const { api, fetch } = makeApi({ 'GET /api/config': config, 'PUT /api/config': config });
    render(<SettingsScreen api={api} visible onSaved={() => undefined} />);
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Reviewer' }), 'blocking');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(fetch).toHaveBeenCalledWith('/api/config', expect.objectContaining({ method: 'PUT', body: '{"reviewer":"blocking"}' }));
  });
});
