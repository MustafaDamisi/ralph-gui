import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../web/src/App.js';
import { DEMO_CHANGE, makeApi, workspace } from './helpers.js';

afterEach(cleanup);

describe('App shell', () => {
  it('Tabs shown, with root path and change selector', async () => {
    const { api } = makeApi({ 'GET /api/workspace': workspace(), 'GET /api/changes/demo': DEMO_CHANGE });
    render(<App api={api} />);
    expect(await screen.findByRole('tab', { name: 'Plan' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Implement' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Validate' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Review' })).toBeTruthy();
    expect(screen.getAllByRole('tab').map((t) => t.textContent?.replace(/^\W+/, ''))).toEqual([
      'Overview',
      'Plan',
      'Implement',
      'Review',
      'Validate',
      'History',
      'Specs',
      'Settings',
      'Terminal',
    ]);
    expect(screen.getByRole('tab', { name: /Overview/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('/repos/demo')).toBeTruthy();
    expect((screen.getByRole('combobox', { name: 'Change' }) as HTMLSelectElement).value).toBe('demo');
    expect(screen.queryByRole('button', { name: 'Initialize OpenSpec' })).toBeNull();
  });

  it('Init offered when there is no OpenSpec folder', async () => {
    const { api, fetch } = makeApi({
      'GET /api/workspace': workspace({ hasOpenSpec: false, changes: [] }),
      'POST /api/workspace/init': workspace({ hasOpenSpec: true, changes: [] }),
    });
    render(<App api={api} />);
    const button = await screen.findByRole('button', { name: 'Initialize OpenSpec' });
    expect(screen.queryByRole('tab')).toBeNull();
    await userEvent.click(button);
    expect(fetch).toHaveBeenCalledWith('/api/workspace/init', expect.objectContaining({ method: 'POST' }));
    expect(await screen.findByRole('tab', { name: 'Plan' })).toBeTruthy();
  });

  it('switches tabs', async () => {
    const { api } = makeApi({ 'GET /api/workspace': workspace(), 'GET /api/changes/demo': DEMO_CHANGE });
    render(<App api={api} />);
    await userEvent.click(await screen.findByRole('tab', { name: 'Validate' }));
    expect(screen.getByRole('tab', { name: 'Validate' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('button', { name: 'Run validators' })).toBeTruthy();
  });

  it('shows API errors', async () => {
    const { api } = makeApi({});
    render(<App api={api} />);
    expect(await screen.findByText(/no mock for GET \/api\/workspace/)).toBeTruthy();
  });
});
