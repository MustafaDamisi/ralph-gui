import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChangeInfo, TaskInfo } from '../../web/src/api.js';
import { ImplementScreen } from '../../web/src/screens/ImplementScreen.js';
import { makeApi, workspace } from './helpers.js';

afterEach(cleanup);

const TASKS: TaskInfo[] = [
  { id: '1.1', title: 'First', done: false, line: 1, body: '  - **Test plan:** it works', section: '1. Setup' },
  { id: '1.2', title: 'Second', done: false, line: 3, body: '  - **After:** 1.1', section: '1. Setup', after: ['1.1'] },
];
const CHANGE: ChangeInfo = { name: 'demo', proposal: '# P', tasksMd: '', tasks: TASKS, specs: [] };

function setup(routes: Record<string, unknown> = {}) {
  const ctx = makeApi({ 'GET /api/changes/demo': CHANGE, ...routes });
  render(<ImplementScreen api={ctx.api} change="demo" config={workspace().config} />);
  return ctx;
}

const bodyOf = (fetch: ReturnType<typeof makeApi>['fetch'], method: string, url: string): string | undefined =>
  fetch.mock.calls.find(([u, i]) => u === url && i?.method === method)?.[1]?.body as string | undefined;

describe('Task editing on Implement', () => {
  it('Edit and save', async () => {
    const renamed = { ...TASKS[0]!, title: 'Better title' };
    const { fetch } = setup({ 'PATCH /api/changes/demo/tasks/1.1': { task: renamed, tasks: [renamed, TASKS[1]], warnings: [] } });
    await userEvent.click(await screen.findByRole('button', { name: 'Details 1.1' }));
    expect(screen.getByText('- **Test plan:** it works')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const title = screen.getByRole('textbox', { name: 'Title of 1.1' });
    await userEvent.clear(title);
    await userEvent.type(title, 'Better title');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(bodyOf(fetch, 'PATCH', '/api/changes/demo/tasks/1.1')).toBe(JSON.stringify({ title: 'Better title', body: '  - **Test plan:** it works' }));
    expect(await within(screen.getByTestId('task-1.1')).findByText('Better title')).toBeTruthy();
  });

  it('Add gets the next id', async () => {
    const added: TaskInfo = { id: '1.3', title: 'New task', done: false, line: 5, body: '', section: '1. Setup' };
    const { fetch } = setup({ 'POST /api/changes/demo/tasks': { task: added, tasks: [...TASKS, added], warnings: [] } });
    await screen.findByTestId('task-1.1');
    await userEvent.type(screen.getByRole('textbox', { name: 'New task title' }), 'New task');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Section' }), '1. Setup');
    await userEvent.click(screen.getByRole('button', { name: 'Add task' }));
    expect(bodyOf(fetch, 'POST', '/api/changes/demo/tasks')).toBe(JSON.stringify({ title: 'New task', section: '1. Setup' }));
    const row = await screen.findByTestId('task-1.3');
    expect(within(row).getByText('1.3')).toBeTruthy();
    expect(within(row).getByText('New task')).toBeTruthy();
    expect((within(row).getByRole('checkbox', { name: 'Select 1.3' }) as HTMLInputElement).checked).toBe(true);
  });

  it('Delete asks twice when other tasks depend on it, and shows warnings', async () => {
    const { fetch } = setup({ 'DELETE /api/changes/demo/tasks/1.1': { tasks: [TASKS[1]], warnings: ['1.2 depends on 1.1 (After: hint); update or remove that hint.'] } });
    await userEvent.click(await screen.findByRole('button', { name: 'Details 1.1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    expect(screen.getByText(/1\.2 depends on 1\.1\. Delete anyway\?/)).toBeTruthy();
    expect(fetch.mock.calls.some(([, i]) => i?.method === 'DELETE')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Delete anyway' }));
    await waitFor(() => expect(screen.queryByTestId('task-1.1')).toBeNull());
    expect(screen.getByRole('status').textContent).toContain('1.2 depends on 1.1');
  });

  it('Up/Down call the move endpoint', async () => {
    const { fetch } = setup({ 'POST /api/changes/demo/tasks/1.2/move': { tasks: [TASKS[1], TASKS[0]], warnings: ['1.2 comes before 1.1, but its After: hint says it runs after 1.1.'] } });
    await userEvent.click(await screen.findByRole('button', { name: 'Details 1.2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Move 1.2 up' }));
    expect(bodyOf(fetch, 'POST', '/api/changes/demo/tasks/1.2/move')).toBe('{"direction":"up"}');
    expect(await screen.findByText(/comes before 1\.1/)).toBeTruthy();
  });
});
