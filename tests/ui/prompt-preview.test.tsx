import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImplementScreen } from '../../web/src/screens/ImplementScreen.js';
import { PlanScreen } from '../../web/src/screens/PlanScreen.js';
import { DEMO_CHANGE, makeApi, workspace } from './helpers.js';

afterEach(cleanup);

const bodyOf = (fetch: ReturnType<typeof makeApi>['fetch'], method: string, url: string): string | undefined =>
  fetch.mock.calls.find(([u, i]) => u === url && i?.method === method)?.[1]?.body as string | undefined;

describe('View prompt', () => {
  it('shows the exact prompt; Copy writes it to the clipboard; Esc closes', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { api, fetch } = makeApi({ 'GET /api/changes/demo': DEMO_CHANGE, 'POST /api/runs/preview': { prompt: 'You are implementing task 1.1 …', taskId: '1.1' } });
    render(<ImplementScreen api={api} change="demo" config={workspace().config} />);
    await screen.findByTestId('task-1.1');
    await userEvent.click(screen.getByRole('button', { name: 'View prompt' }));
    const dialog = await screen.findByRole('dialog', { name: 'Implement prompt (attempt 1)' });
    expect((await screen.findByLabelText('Prompt')).textContent).toBe('You are implementing task 1.1 …');
    expect(bodyOf(fetch, 'POST', '/api/runs/preview')).toBe('{"change":"demo","taskIds":["1.1","1.2"]}');
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith('You are implementing task 1.1 …');
    expect(dialog).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Plan has View prompt too', async () => {
    const { api, fetch } = makeApi({ 'POST /api/plan/preview': { prompt: '# Plan: requirements' } });
    render(<PlanScreen api={api} change={undefined} root="/r" onChangeCreated={() => undefined} />);
    await userEvent.type(screen.getByRole('textbox'), 'Add a cache');
    await userEvent.click(screen.getByRole('button', { name: 'View prompt' }));
    expect((await screen.findByLabelText('Prompt')).textContent).toBe('# Plan: requirements');
    expect(bodyOf(fetch, 'POST', '/api/plan/preview')).toBe('{"idea":"Add a cache"}');
  });
});

describe('Extra instruction', () => {
  it('Extra instruction sent', async () => {
    const { api, fetch } = makeApi({ 'GET /api/changes/demo': DEMO_CHANGE, 'POST /api/runs': { runId: 'r1' } });
    render(<ImplementScreen api={api} change="demo" config={workspace().config} />);
    await screen.findByTestId('task-1.1');
    await userEvent.type(screen.getByRole('textbox', { name: 'Extra instruction (this run only)' }), 'prefer small functions');
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(JSON.parse(bodyOf(fetch, 'POST', '/api/runs')!)).toMatchObject({ extraInstructions: 'prefer small functions' });
  });

  it('Save to task writes it into the task body through PATCH', async () => {
    const updated = { ...DEMO_CHANGE.tasks[0]!, body: '  - **Note:** prefer small functions' };
    const { api, fetch } = makeApi({ 'GET /api/changes/demo': DEMO_CHANGE, 'PATCH /api/changes/demo/tasks/1.1': { task: updated, tasks: [updated, DEMO_CHANGE.tasks[1]], warnings: [] } });
    render(<ImplementScreen api={api} change="demo" config={workspace().config} />);
    await screen.findByTestId('task-1.1');
    const box = screen.getByRole('textbox', { name: 'Extra instruction (this run only)' }) as HTMLTextAreaElement;
    await userEvent.type(box, 'prefer small functions');
    await userEvent.click(screen.getByRole('button', { name: 'Save to task 1.1' }));
    expect(bodyOf(fetch, 'PATCH', '/api/changes/demo/tasks/1.1')).toBe('{"body":"  - **Note:** prefer small functions"}');
    await waitFor(() => expect(box.value).toBe(''));
  });
});
