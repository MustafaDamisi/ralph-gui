import { act, cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { ValidateScreen } from '../../web/src/screens/ValidateScreen.js';
import { FakeEventSource, makeApi, workspace } from './helpers.js';

afterEach(cleanup);

describe('Validate screen', () => {
  it('Results rendered: pass/fail badges and expandable output', async () => {
    const { api, fetch } = makeApi({ 'POST /api/validate': { runId: 'r1' } });
    render(<ValidateScreen api={api} validators={workspace().config.validators} />);
    expect(within(screen.getByTestId('validator-test')).getByText('not run')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Run validators' }));
    expect(fetch).toHaveBeenCalledWith('/api/validate', expect.objectContaining({ method: 'POST' }));
    const es = FakeEventSource.last();
    act(() => {
      es.emit({ type: 'run_started', kind: 'validate' });
      es.emit({ type: 'validator_result', id: 'test', command: 'npm run test', passed: true, output: '10 passed', durationMs: 1200 });
      es.emit({ type: 'validator_result', id: 'lint', command: 'npm run lint', passed: false, output: 'no-unused-vars', durationMs: 300 });
      es.emit({ type: 'run_finished', status: 'failed', totalCostUsd: 0 });
    });
    const test = screen.getByTestId('validator-test');
    const lint = screen.getByTestId('validator-lint');
    expect(within(test).getByText('pass')).toBeTruthy();
    expect(within(lint).getByText('fail')).toBeTruthy();
    expect(within(lint).getByText('Output').closest('details')).toBeTruthy();
    expect(within(lint).getByText('no-unused-vars')).toBeTruthy();
  });
});
