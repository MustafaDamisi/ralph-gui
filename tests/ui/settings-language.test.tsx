import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { ConfigInfo, Overview } from '../../web/src/api.js';
import { OverviewScreen } from '../../web/src/screens/OverviewScreen.js';
import { SettingsScreen } from '../../web/src/screens/SettingsScreen.js';
import { ValidateScreen } from '../../web/src/screens/ValidateScreen.js';
import { makeApi, workspace } from './helpers.js';

afterEach(cleanup);

const PY_CONFIG: ConfigInfo = {
  values: {},
  effective: { ...workspace().config, projectLanguage: 'python' },
  defaults: {
    allowedTools: ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(python -m pytest *)', 'Bash(python -m unittest *)', 'Bash(ruff *)', 'Bash(mypy *)'],
    maxAttemptsPerTask: 3,
    runBudgetUsd: 5,
    checkpointCommits: false,
    isolation: 'branch',
  },
  detectedValidators: [
    { id: 'test', command: 'python -m pytest -q' },
    { id: 'lint', command: 'ruff check .' },
  ],
  detectedLanguage: { language: 'python', marker: 'pyproject.toml', alsoDetected: [] },
  warnings: [],
};

describe('Language in Settings', () => {
  it('Settings shows detection and the detected validators', async () => {
    const { api } = makeApi({ 'GET /api/config': PY_CONFIG });
    render(<SettingsScreen api={api} visible onSaved={() => undefined} />);
    const line = await screen.findByText(/Detected language:/);
    expect(line.textContent).toBe('Detected language: Python (from pyproject.toml)');
    expect(screen.getByText('python -m pytest -q')).toBeTruthy();
    expect((screen.getByRole('combobox', { name: 'Language' }) as HTMLSelectElement).value).toBe('');
  });

  it('saves the override, and Auto sends nothing', async () => {
    const { api, fetch } = makeApi({ 'GET /api/config': PY_CONFIG, 'PUT /api/config': PY_CONFIG });
    render(<SettingsScreen api={api} visible onSaved={() => undefined} />);
    const select = (await screen.findByRole('combobox', { name: 'Language' })) as HTMLSelectElement;
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(fetch.mock.calls.find(([u, i]) => u === '/api/config' && i?.method === 'PUT')?.[1]?.body).not.toContain('language');
    await userEvent.selectOptions(select, 'go');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const puts = fetch.mock.calls.filter(([u, i]) => u === '/api/config' && i?.method === 'PUT');
    expect(JSON.parse(puts.at(-1)![1]!.body as string)).toMatchObject({ language: 'go' });
  });

  it('shows "also detected" for a monorepo', async () => {
    const { api } = makeApi({ 'GET /api/config': { ...PY_CONFIG, detectedLanguage: { language: 'node', marker: 'package.json', alsoDetected: ['python'] } } });
    render(<SettingsScreen api={api} visible onSaved={() => undefined} />);
    expect(await screen.findByText(/also detected: Python/)).toBeTruthy();
  });
});

describe('Language on Overview and Validate', () => {
  it('Overview shows the language pill next to the branch', async () => {
    const overview: Overview = {
      root: '/r',
      git: { branch: 'main', detached: false, upstream: null, ahead: 0, behind: 0, uncommitted: 0, lastCommits: [] },
      changes: [],
      pendingReview: null,
      recentRuns: [],
      language: 'go',
    };
    const { api } = makeApi({ 'GET /api/overview': overview });
    render(<OverviewScreen api={api} visible onOpenChange={() => undefined} onGoToReview={() => undefined} onChanged={() => undefined} />);
    const pill = await screen.findByTitle('Project language');
    expect(pill.textContent).toBe('Go');
    expect(within(pill.parentElement!).getByText('main')).toBeTruthy();
  });

  it('Validate names the language when there are no validators', () => {
    const { api } = makeApi({});
    render(<ValidateScreen api={api} validators={[]} language="python" />);
    expect(screen.getByText(/^No validators found for Python: add a pytest config/)).toBeTruthy();
  });
});
