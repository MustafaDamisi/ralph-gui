import { act, cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImplementScreen } from '../../web/src/screens/ImplementScreen.js';
import { SettingsScreen } from '../../web/src/screens/SettingsScreen.js';
import { NOTIFY_KEY } from '../../web/src/signals.js';
import { DEMO_CHANGE, FakeEventSource, makeApi, workspace } from './helpers.js';

const constructed: Array<{ title: string; body?: string }> = [];

class FakeNotification {
  static permission: NotificationPermission = 'granted';
  static requestPermission = vi.fn(async () => FakeNotification.permission);
  onclick: (() => void) | null = null;
  constructor(title: string, options?: { body?: string }) {
    constructed.push({ title, ...(options?.body ? { body: options.body } : {}) });
  }
  close(): void {}
}

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
}

beforeEach(() => {
  constructed.length = 0;
  FakeNotification.permission = 'granted';
  vi.stubGlobal('Notification', FakeNotification);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  setHidden(false);
  document.title = 'Ralph GUI';
});

async function finishRun(status: 'completed' | 'failed', cost: number): Promise<void> {
  const { api } = makeApi({ 'GET /api/changes/demo': DEMO_CHANGE, 'POST /api/runs': { runId: 'r1' } });
  render(<ImplementScreen api={api} change="demo" config={workspace().config} />);
  await screen.findByTestId('task-1.1');
  await userEvent.click(screen.getByRole('button', { name: 'Run' }));
  const es = FakeEventSource.last();
  act(() => es.emit({ type: 'run_started', kind: 'implement', mode: 'single', change: 'demo' }));
  expect(document.title).toBe('▶ Running… — Ralph GUI');
  act(() => es.emit({ type: 'run_finished', status, totalCostUsd: cost }));
}

describe('Run finished signals', () => {
  it('Title and notification', async () => {
    localStorage.setItem(NOTIFY_KEY, 'on');
    setHidden(true);
    await finishRun('completed', 0.42);
    expect(document.title).toBe('✓ Done — Ralph GUI');
    expect(constructed).toHaveLength(1);
    expect(constructed[0]!.body).toContain('completed');
    expect(constructed[0]!.body).toContain('$0.42');
    expect(constructed[0]!.body).toContain('demo');
    // Back to the normal title once the tab is visible again.
    setHidden(false);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(document.title).toBe('Ralph GUI');
  });

  it('No notification when off', async () => {
    setHidden(true);
    await finishRun('failed', 0.1);
    expect(constructed).toHaveLength(0);
    expect(document.title).toBe('✗ Failed — Ralph GUI');
  });

  it('No notification when permission is denied or the tab is visible', async () => {
    localStorage.setItem(NOTIFY_KEY, 'on');
    FakeNotification.permission = 'denied';
    setHidden(true);
    await finishRun('completed', 0.1);
    expect(constructed).toHaveLength(0);
    cleanup();
    FakeNotification.permission = 'granted';
    setHidden(false);
    await finishRun('completed', 0.1);
    expect(constructed).toHaveLength(0);
  });

  it('Settings toggle asks for permission and remembers the choice', async () => {
    FakeNotification.permission = 'default';
    FakeNotification.requestPermission.mockImplementationOnce(async () => {
      FakeNotification.permission = 'granted';
      return 'granted';
    });
    const { api } = makeApi({ 'GET /api/config': { values: {}, effective: workspace().config, defaults: { allowedTools: [], maxAttemptsPerTask: 3, runBudgetUsd: 5, checkpointCommits: false, isolation: 'branch' }, detectedValidators: [], warnings: [] } });
    render(<SettingsScreen api={api} visible onSaved={() => undefined} />);
    const toggle = (await screen.findByRole('checkbox', { name: /Notify when a run finishes/ })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    await userEvent.click(toggle);
    expect(FakeNotification.requestPermission).toHaveBeenCalled();
    await vi.waitFor(() => expect(toggle.checked).toBe(true));
    expect(localStorage.getItem(NOTIFY_KEY)).toBe('on');
  });
});
