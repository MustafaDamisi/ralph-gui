import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../web/src/App.js';
import { GitSetupCard } from '../../web/src/components/GitSetupCard.js';
import { ImplementScreen } from '../../web/src/screens/ImplementScreen.js';
import { DEMO_CHANGE, makeApi, workspace } from './helpers.js';

afterEach(cleanup);
beforeEach(() => localStorage.clear());

describe('Git setup on Overview', () => {
  it('Secrets must be confirmed before the first commit', async () => {
    const { api, fetch } = makeApi({
      'GET /api/git/initial-commit/preview': { files: ['src/a.ts', 'config/prod.key'], suspicious: ['config/prod.key'], identity: null },
      'POST /api/git/initial-commit': { commit: 'a'.repeat(40) },
    });
    let done = 0;
    render(<GitSetupCard api={api} isRepo onDone={() => (done += 1)} />);
    expect(await screen.findByText('may contain secrets')).toBeTruthy();
    const commit = screen.getByRole('button', { name: 'Make first commit' }) as HTMLButtonElement;
    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'Dev');
    await userEvent.type(screen.getByRole('textbox', { name: 'Email' }), 'dev@example.com');
    expect(commit.disabled).toBe(true);
    await userEvent.click(screen.getByRole('checkbox', { name: 'I checked these files' }));
    expect(commit.disabled).toBe(false);
    await userEvent.click(commit);
    expect(fetch).toHaveBeenCalledWith(
      '/api/git/initial-commit',
      expect.objectContaining({ method: 'POST', body: '{"name":"Dev","email":"dev@example.com","confirmSuspicious":true}' }),
    );
    expect(done).toBe(1);
  });

  it('starts with Initialize git for a plain folder, then shows the preview', async () => {
    const { api, fetch } = makeApi({
      'POST /api/git/init': workspace(),
      'GET /api/git/initial-commit/preview': { files: ['a.txt'], suspicious: [], identity: { name: 'Me', email: 'me@x.io' } },
      'POST /api/git/initial-commit': { commit: 'b'.repeat(40) },
    });
    render(<GitSetupCard api={api} isRepo={false} onDone={() => undefined} />);
    await userEvent.click(screen.getByRole('button', { name: 'Initialize git' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Make first commit' }));
    expect(fetch).toHaveBeenCalledWith('/api/git/initial-commit', expect.objectContaining({ body: '{}' }));
  });
});

describe('Model picker', () => {
  it('Haiku for a run, remembered for the same root', async () => {
    const { api, fetch } = makeApi({ 'GET /api/changes/demo': DEMO_CHANGE, 'POST /api/runs': { runId: 'r1' } });
    const view = render(<ImplementScreen api={api} change="demo" config={workspace().config} root="/r" />);
    await screen.findByTestId('task-1.1');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Model' }), 'haiku');
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(fetch).toHaveBeenCalledWith('/api/runs', expect.objectContaining({ body: '{"change":"demo","taskIds":["1.1","1.2"],"mode":"single","model":"haiku"}' }));
    view.unmount();
    render(<ImplementScreen api={api} change="demo" config={workspace().config} root="/r" />);
    await screen.findByTestId('task-1.1');
    expect((screen.getByRole('combobox', { name: 'Model' }) as HTMLSelectElement).value).toBe('haiku');
  });

  it('Default sends no model; custom sends the typed id', async () => {
    const { api, fetch } = makeApi({ 'GET /api/changes/demo': DEMO_CHANGE, 'POST /api/runs': { runId: 'r1' } });
    render(<ImplementScreen api={api} change="demo" config={{ ...workspace().config, model: 'sonnet' }} root="/other" />);
    await screen.findByTestId('task-1.1');
    expect(screen.getByRole('option', { name: 'Default (sonnet)' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(fetch).toHaveBeenLastCalledWith('/api/runs', expect.objectContaining({ body: '{"change":"demo","taskIds":["1.1","1.2"],"mode":"single"}' }));
  });
});

describe('Open in buttons', () => {
  it('Open terminal', async () => {
    const { api, fetch } = makeApi({
      'GET /api/workspace': workspace(),
      'GET /api/overview': { root: '/repos/demo', git: null, changes: [], pendingReview: null, recentRuns: [] },
      'GET /api/changes/demo': DEMO_CHANGE,
      'POST /api/open': { ok: true },
    });
    render(<App api={api} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open in…' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Terminal' }));
    expect(fetch).toHaveBeenCalledWith('/api/open', expect.objectContaining({ method: 'POST', body: '{"target":"terminal"}' }));
  });
});
