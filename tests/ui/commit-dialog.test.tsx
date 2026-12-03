import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { GitStatusInfo, Overview } from '../../web/src/api.js';
import { OverviewScreen } from '../../web/src/screens/OverviewScreen.js';
import { makeApi } from './helpers.js';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function overview(uncommitted: number): Overview {
  return {
    root: '/repos/demo',
    git: { branch: 'main', detached: false, upstream: null, ahead: 0, behind: 0, uncommitted, lastCommits: [{ hash: 'abc1234567', subject: 'base', author: 'A', date: '2026-12-01T10:00:00Z' }] },
    changes: [],
    pendingReview: null,
    recentRuns: [],
    language: 'node',
  };
}

const STATUS: GitStatusInfo = {
  branch: 'main',
  uncommitted: 3,
  fallbackIdentity: false,
  files: [
    { path: 'a.txt', status: 'M' },
    { path: 'b.txt', status: '??' },
    { path: '.env', status: 'M', excluded: true },
  ],
};

function renderOverview(routes: Record<string, unknown>) {
  const ctx = makeApi(routes);
  render(<OverviewScreen api={ctx.api} visible onOpenChange={() => undefined} onGoToReview={() => undefined} onChanged={() => undefined} />);
  return ctx;
}

const bodyOf = (fetch: ReturnType<typeof makeApi>['fetch'], url: string): string | undefined =>
  fetch.mock.calls.find(([u]) => u === url)?.[1]?.body as string | undefined;

describe('Commit dialog', () => {
  it('Edit and commit selected files', async () => {
    const { fetch } = renderOverview({
      'GET /api/overview': overview(3),
      'GET /api/git/status': STATUS,
      'POST /api/git/commit/preview': { message: 'feat: x', files: ['a.txt'], excluded: [], diffStat: ' a.txt | 2 +-', model: null, modelSource: 'default', costUsd: 0.0031, runId: 'c1' },
      'POST /api/git/commit': { commit: 'deadbeef' },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Commit with AI' }));
    const dialog = await screen.findByRole('dialog', { name: 'Commit with AI' });
    expect(await within(dialog).findByText(/excluded from AI preview/)).toBeTruthy();
    expect((within(dialog).getByRole('checkbox', { name: 'Include .env' }) as HTMLInputElement).checked).toBe(false);
    expect(within(dialog).getByText('Hooks will run. Nothing is committed until you click Commit.')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Commit' }) as HTMLButtonElement).disabled).toBe(true);

    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Include b.txt' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Generate message' }));
    expect(bodyOf(fetch, '/api/git/commit/preview')).toBe('{"files":["a.txt"]}');
    const textarea = within(dialog).getByRole('textbox', { name: 'Commit message' }) as HTMLTextAreaElement;
    expect(textarea.value).toBe('feat: x');
    expect(within(dialog).getByText(/Using Claude Code default \(no model set\)/)).toBeTruthy();
    expect(within(dialog).getByText(/\$0\.0031/)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Regenerate' })).toBeTruthy();

    await userEvent.clear(textarea);
    await userEvent.type(textarea, 'fix: y');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Commit' }));
    expect(bodyOf(fetch, '/api/git/commit')).toBe('{"message":"fix: y","files":["a.txt"]}');
  });

  it('warns about a long subject without blocking', async () => {
    renderOverview({ 'GET /api/overview': overview(1), 'GET /api/git/status': STATUS });
    await userEvent.click(await screen.findByRole('button', { name: 'Commit with AI' }));
    const dialog = await screen.findByRole('dialog', { name: 'Commit with AI' });
    await within(dialog).findByText(/excluded from AI preview/);
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Commit message' }), `feat: ${'x'.repeat(80)}`);
    expect(within(dialog).getByText(/over 72/)).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Commit' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('Hidden when clean, Cancel commits nothing', async () => {
    renderOverview({ 'GET /api/overview': overview(0) });
    await screen.findByText(/0 uncommitted/);
    expect(screen.queryByRole('button', { name: 'Commit with AI' })).toBeNull();
    cleanup();

    const { fetch } = renderOverview({ 'GET /api/overview': overview(2), 'GET /api/git/status': STATUS });
    await userEvent.click(await screen.findByRole('button', { name: 'Commit with AI' }));
    const dialog = await screen.findByRole('dialog', { name: 'Commit with AI' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Commit with AI' })).toBeNull();
    expect(fetch.mock.calls.some(([u]) => u === '/api/git/commit' || u === '/api/git/commit/preview')).toBe(false);
  });
});
