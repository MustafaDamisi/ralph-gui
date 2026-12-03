import { act, cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { ConfigInfo, HistoryInfo, Overview } from '../../web/src/api.js';
import { App } from '../../web/src/App.js';
import { ImplementScreen } from '../../web/src/screens/ImplementScreen.js';
import { HistoryScreen } from '../../web/src/screens/HistoryScreen.js';
import { SettingsScreen } from '../../web/src/screens/SettingsScreen.js';
import { SpecsScreen } from '../../web/src/screens/SpecsScreen.js';
import { DEMO_CHANGE, FakeEventSource, errorResponse, makeApi, workspace } from './helpers.js';

afterEach(cleanup);

const EMPTY_CHANGE = { name: 'demo', proposal: null, tasksMd: '', tasks: [], specs: [] };

const OVERVIEW: Overview = {
  root: '/repos/demo',
  git: {
    branch: 'main',
    detached: false,
    upstream: 'origin/main',
    ahead: 2,
    behind: 0,
    uncommitted: 3,
    lastCommits: [{ hash: 'abcdef1234567890', subject: 'Add things', author: 'Mustafa', date: '2026-12-01T10:00:00Z' }],
  },
  changes: [{ name: 'demo', done: 1, total: 3 }],
  pendingReview: { id: 's1', branch: 'ralph/s1', baseBranch: 'main' },
  recentRuns: [],
  language: 'node',
};

describe('Repo switcher', () => {
  it('Open a recent repo', async () => {
    const { api, fetch } = makeApi({
      'GET /api/workspace': workspace({ root: 'C:\\a' }),
      'GET /api/overview': { ...OVERVIEW, root: 'C:\\a' },
      'GET /api/changes/demo': EMPTY_CHANGE,
      'GET /api/recent': [
        { path: 'C:\\a', openedAt: '2026-12-02T10:00:00Z' },
        { path: 'C:\\b', openedAt: '2026-12-01T10:00:00Z' },
      ],
      'POST /api/workspace/open': workspace({ root: 'C:\\b', changes: [] }),
    });
    render(<App api={api} />);
    await userEvent.click(await screen.findByRole('button', { name: /C:\\a/ }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Switch repository' })).getByRole('button', { name: 'C:\\b' }));
    expect(fetch).toHaveBeenCalledWith('/api/workspace/open', expect.objectContaining({ method: 'POST', body: '{"path":"C:\\\\b"}' }));
    expect(await screen.findByRole('button', { name: /C:\\b/ })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Switch repository' })).toBeNull();
  });

  it('Error shown and the panel stays open', async () => {
    const { api } = makeApi({
      'GET /api/workspace': workspace(),
      'GET /api/overview': OVERVIEW,
      'GET /api/changes/demo': EMPTY_CHANGE,
      'GET /api/recent': [],
      'POST /api/workspace/open': () => errorResponse(409, { error: 'A run is already active' }),
    });
    render(<App api={api} />);
    await userEvent.click(await screen.findByRole('button', { name: /\/repos\/demo/ }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Folder path' }), 'C:\\other');
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByText('A run is already active')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Switch repository' })).toBeTruthy();
  });
});

describe('Overview screen', () => {
  it('Overview content; opening a change shows Implement', async () => {
    const { api } = makeApi({ 'GET /api/workspace': workspace(), 'GET /api/overview': OVERVIEW, 'GET /api/changes/demo': DEMO_CHANGE });
    render(<App api={api} />);
    const panel = await screen.findByRole('tabpanel', { name: /Overview/ });
    expect(await within(panel).findByText('main', { selector: '.pill' })).toBeTruthy();
    expect(within(panel).getByText('↑2')).toBeTruthy();
    expect(within(panel).getByText(/3 uncommitted/)).toBeTruthy();
    expect(within(panel).getByText('1/3')).toBeTruthy();
    expect(within(panel).getByText('Add things')).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Go to review' })).toBeTruthy();
    await userEvent.click(within(panel).getByRole('button', { name: 'demo' }));
    expect(screen.getByRole('tab', { name: /Implement/ }).getAttribute('aria-selected')).toBe('true');
    expect((screen.getByRole('combobox', { name: 'Change' }) as HTMLSelectElement).value).toBe('demo');
  });

  it('says when the folder is not a git repository', async () => {
    const { api } = makeApi({ 'GET /api/workspace': workspace(), 'GET /api/overview': { ...OVERVIEW, git: null, pendingReview: null }, 'GET /api/changes/demo': DEMO_CHANGE });
    render(<App api={api} />);
    expect(await screen.findByText('Not a git repository')).toBeTruthy();
  });
});

describe('History screen', () => {
  it('Replay a run', async () => {
    const history: HistoryInfo = {
      runs: [
        {
          id: 'r1',
          kind: 'implement',
          mode: 'loop',
          change: 'demo',
          status: 'blocked',
          startedAt: '2026-12-01T10:00:00Z',
          finishedAt: '2026-12-01T10:02:30Z',
          durationMs: 150000,
          totalCostUsd: 1.25,
          tasks: { done: 1, failed: 0, blocked: 1, stopped: 0 },
          tasksBreakdown: [],
          validatorFailures: 0,
        },
      ],
      totals: { today: 0, last7Days: 1.25, allTime: 1.25 },
    };
    const { api } = makeApi({
      'GET /api/history': history,
      'GET /api/runs/r1/log': {
        events: [
          { type: 'run_started', kind: 'implement', runId: 'r1', seq: 0, ts: '' },
          { type: 'log', text: 'hello from r1', runId: 'r1', seq: 1, ts: '' },
        ],
      },
    });
    render(<HistoryScreen api={api} visible />);
    const row = await screen.findByTestId('run-r1');
    expect(screen.getAllByText('$1.25').length).toBeGreaterThanOrEqual(2);
    expect(within(row).getByText('blocked')).toBeTruthy();
    expect(within(row).getByText('2m 30s')).toBeTruthy();
    await userEvent.click(within(row).getByRole('button', { name: 'Show run r1' }));
    expect((await screen.findByRole('log')).textContent).toContain('hello from r1');
  });
});

const CONFIG: ConfigInfo = {
  values: {},
  effective: workspace().config,
  defaults: {
    allowedTools: ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(npm run *)', 'Bash(npm test*)', 'Bash(npx vitest *)'],
    maxAttemptsPerTask: 5,
    runBudgetUsd: 5,
    checkpointCommits: false,
    isolation: 'branch',
  },
  detectedValidators: [{ id: 'test', command: 'npm run test' }],
  warnings: [],
};

describe('Settings screen', () => {
  it('Save only changed fields', async () => {
    const { api, fetch } = makeApi({ 'GET /api/config': CONFIG, 'PUT /api/config': { ...CONFIG, values: { maxAttemptsPerTask: 3 } } });
    render(<SettingsScreen api={api} visible onSaved={() => undefined} />);
    const attempts = await screen.findByRole('spinbutton', { name: 'Max attempts per task' });
    await userEvent.clear(attempts);
    await userEvent.type(attempts, '3');
    expect((screen.getByRole('checkbox', { name: /Checkpoint commits/ }) as HTMLInputElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(fetch).toHaveBeenCalledWith('/api/config', expect.objectContaining({ method: 'PUT', body: '{"maxAttemptsPerTask":3}' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('Warning and error shown', async () => {
    const { api } = makeApi({
      'GET /api/config': { ...CONFIG, warnings: ['Bash gives Claude unrestricted shell access'] },
      'PUT /api/config': () => errorResponse(400, { error: 'runBudgetUsd must be a positive number' }),
    });
    render(<SettingsScreen api={api} visible onSaved={() => undefined} />);
    expect(await screen.findByText('Bash gives Claude unrestricted shell access')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('runBudgetUsd must be a positive number')).toBeTruthy();
  });

  it('custom validators and reset to defaults', async () => {
    const { api, fetch } = makeApi({ 'GET /api/config': CONFIG, 'PUT /api/config': CONFIG });
    render(<SettingsScreen api={api} visible onSaved={() => undefined} />);
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Use detected validators' }));
    await userEvent.clear(screen.getByRole('textbox', { name: 'Validator 1 command' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Validator 1 command' }), 'make test');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(fetch).toHaveBeenCalledWith('/api/config', expect.objectContaining({ body: '{"validators":[{"id":"test","command":"make test"}]}' }));
    await userEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect(fetch).toHaveBeenLastCalledWith('/api/config', expect.objectContaining({ method: 'PUT', body: '{}' }));
  });
});

describe('Specs screen', () => {
  it('Browse a domain (read-only)', async () => {
    const { api } = makeApi({
      'GET /api/specs': [{ domain: 'api', purpose: 'HTTP API', requirementCount: 2, scenarioCount: 4 }],
      'GET /api/specs/api': {
        domain: 'api',
        purpose: 'HTTP API',
        content: '# api',
        requirements: [
          { name: 'Local-only server', scenarios: ['Foreign host rejected'] },
          { name: 'Run endpoints', scenarios: ['Invalid mode', 'One run at a time', 'Events streamed'] },
        ],
      },
    });
    render(<SpecsScreen api={api} visible />);
    await userEvent.click(await screen.findByRole('button', { name: /api/ }));
    expect(await screen.findByText('Run endpoints')).toBeTruthy();
    expect(screen.getByText('Events streamed')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    await userEvent.click(screen.getByRole('checkbox', { name: /Show markdown/ }));
    expect(screen.getByText('# api')).toBeTruthy();
  });
});

describe('Archive action', () => {
  it('Archive with an allowed open task', async () => {
    const change = {
      ...DEMO_CHANGE,
      tasks: [
        { id: '1.1', title: 'Done', done: true, line: 0, body: '' },
        { id: '9.1', title: 'Dogfood', done: false, line: 1, body: '' },
      ],
    };
    const { api, fetch } = makeApi({ 'GET /api/changes/demo': change, 'POST /api/changes/demo/archive': { runId: 'a1' } });
    render(<ImplementScreen api={api} change="demo" config={workspace().config} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Archive change' }));
    const archive = await screen.findByRole('button', { name: 'Archive' });
    expect((archive as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Allow 9.1' }));
    expect((archive as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(archive);
    expect(fetch).toHaveBeenCalledWith('/api/changes/demo/archive', expect.objectContaining({ method: 'POST', body: '{"allowOpen":["9.1"]}' }));
    act(() => {
      FakeEventSource.last().emit({ type: 'run_started', kind: 'archive', change: 'demo' });
      FakeEventSource.last().emit({ type: 'log', text: 'demo: ADDED New thing' });
    });
    expect(screen.getByRole('log', { name: 'Archive output' }).textContent).toContain('demo: ADDED New thing');
  });
});
