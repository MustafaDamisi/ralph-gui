/**
 * Run-finished signals: the document title while a run is active and after it ends, plus an
 * opt-in browser notification when the tab is in the background. No sound, no other channels.
 */
import type { RunEvent } from './api.js';

export const BASE_TITLE = 'Ralph GUI';
export const RUNNING_TITLE = '▶ Running… — Ralph GUI';
export const NOTIFY_KEY = 'ralph.notify';

type Finished = Extract<RunEvent, { type: 'run_finished' }>;

export function notificationsSupported(): boolean {
  return typeof globalThis.Notification === 'function';
}

export function notifyEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem(NOTIFY_KEY) === 'on';
  } catch {
    return false;
  }
}

/** Turns notifications on (asking the browser for permission) or off. Returns the stored state. */
export async function setNotifyEnabled(on: boolean): Promise<boolean> {
  let enabled = on;
  if (on) {
    if (!notificationsSupported()) enabled = false;
    else if (Notification.permission !== 'granted') enabled = (await Notification.requestPermission()) === 'granted';
  }
  try {
    globalThis.localStorage?.setItem(NOTIFY_KEY, enabled ? 'on' : 'off');
  } catch {
    // storage disabled: the setting only lasts for this page
  }
  return enabled;
}

let restoreOnVisible: (() => void) | undefined;

function setTitle(title: string): void {
  if (restoreOnVisible) {
    document.removeEventListener('visibilitychange', restoreOnVisible);
    restoreOnVisible = undefined;
  }
  document.title = title;
}

export function signalRunStarted(): void {
  setTitle(RUNNING_TITLE);
}

const label = (status: string): string => {
  const s = status.replace('_', ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** Title for a finished (or paused) run, kept until the tab becomes visible again. */
function finishedTitle(title: string): void {
  setTitle(title);
  const restore = (): void => {
    if (document.hidden) return;
    document.removeEventListener('visibilitychange', restore);
    restoreOnVisible = undefined;
    document.title = BASE_TITLE;
  };
  restoreOnVisible = restore;
  document.addEventListener('visibilitychange', restore);
}

export function signalRunPaused(): void {
  finishedTitle('⏸ Paused — Ralph GUI');
}

/** Sets the title and, when enabled and the tab is hidden, shows one notification. */
export function signalRunFinished(event: Finished, run: { kind?: string; change?: string }): void {
  finishedTitle(event.status === 'completed' ? '✓ Done — Ralph GUI' : `✗ ${label(event.status)} — Ralph GUI`);
  if (!document.hidden || !notifyEnabled() || !notificationsSupported() || Notification.permission !== 'granted') return;
  const parts = [`${run.kind ?? 'Run'} run ${event.status.replace('_', ' ')}`, ...(run.change ? [run.change] : []), `$${event.totalCostUsd.toFixed(2)}`];
  try {
    const n = new Notification(BASE_TITLE, { body: parts.join(' — ') });
    n.onclick = () => {
      globalThis.focus?.();
      n.close();
    };
  } catch {
    // some browsers refuse notifications outside a service worker; the title still changed
  }
}
