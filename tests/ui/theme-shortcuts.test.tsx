import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../web/src/App.js';
import { DEMO_CHANGE, makeApi, workspace } from './helpers.js';

afterEach(() => {
  cleanup();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

const OVERVIEW = { root: '/repos/demo', git: null, changes: [], pendingReview: null, recentRuns: [], language: 'node' };

function renderApp() {
  const ctx = makeApi({
    'GET /api/workspace': workspace(),
    'GET /api/overview': OVERVIEW,
    'GET /api/changes/demo': DEMO_CHANGE,
    'POST /api/runs': { runId: 'r1' },
  });
  const view = render(<App api={ctx.api} />);
  return { ...ctx, view };
}

const runCalls = (fetch: ReturnType<typeof makeApi>['fetch']): number => fetch.mock.calls.filter(([u, i]) => u === '/api/runs' && i?.method === 'POST').length;

describe('Theme and shortcuts', () => {
  it('Theme persists', async () => {
    const { api } = renderApp();
    const select = (await screen.findByRole('combobox', { name: 'Theme' })) as HTMLSelectElement;
    expect(select.value).toBe('system');
    expect(document.documentElement.dataset.theme).toBeUndefined();
    await userEvent.selectOptions(select, 'dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    cleanup();
    render(<App api={api} />);
    expect(((await screen.findByRole('combobox', { name: 'Theme' })) as HTMLSelectElement).value).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Theme' }), 'system');
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it('Ctrl+Enter runs on Implement when no field has focus', async () => {
    const { fetch } = renderApp();
    await userEvent.click(await screen.findByRole('tab', { name: /Implement/ }));
    await screen.findByTestId('task-1.1');
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(runCalls(fetch)).toBe(1);
  });

  it('Shortcut ignored while typing', async () => {
    const { fetch } = renderApp();
    await userEvent.click(await screen.findByRole('tab', { name: /Implement/ }));
    await screen.findByTestId('task-1.1');
    await userEvent.click(screen.getByRole('textbox', { name: 'Extra instruction (this run only)' }));
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(runCalls(fetch)).toBe(0);
  });

  it('the Shortcuts list opens and closes with Esc', async () => {
    renderApp();
    await userEvent.click(await screen.findByRole('button', { name: 'Shortcuts' }));
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' }).textContent).toContain('Ctrl+Enter');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull();
  });
});
