import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { RunEvent, RunKind, RunMode } from './events.js';

export const MAX_HISTORY = 200;

export type HistoryStatus = Extract<RunEvent, { type: 'run_finished' }>['status'] | 'running' | 'incomplete' | 'paused' | 'interrupted';

export interface RunSummary {
  id: string;
  kind: RunKind;
  mode?: RunMode;
  change?: string;
  model?: string;
  status: HistoryStatus;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  totalCostUsd: number;
  tasks: { done: number; failed: number; blocked: number; stopped: number };
}

export interface CostTotals {
  today: number;
  last7Days: number;
  allTime: number;
}

/** Run ids are plain file names (see makeRunId); anything else is never read. */
export class RunNotFoundError extends Error {
  override name = 'RunNotFoundError';
}

const SAFE_ID = /^[A-Za-z0-9._-]+$/;

function runsDir(root: string): string {
  return path.join(root, '.ralph', 'runs');
}

function parseLines(text: string): RunEvent[] {
  const events: RunEvent[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    try {
      const value: unknown = JSON.parse(line);
      if (typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string') events.push(value as RunEvent);
    } catch {
      // skip corrupt lines
    }
  }
  return events;
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/** Summarizes one run's events; undefined when the log does not start with run_started. */
export function summarize(id: string, events: RunEvent[], activeRunId?: string): RunSummary | undefined {
  const first = events[0];
  if (!first || first.type !== 'run_started') return undefined;
  // A paused run gets run_paused, then run_resumed and later run_finished: the last of these wins.
  let finished: Extract<RunEvent, { type: 'run_finished' }> | undefined;
  let halted: 'paused' | 'interrupted' | undefined;
  const lastTaskStatus = new Map<string, Extract<RunEvent, { type: 'task_finished' }>['status']>();
  let cost = 0;
  for (const e of events) {
    if (e.type === 'task_finished') lastTaskStatus.set(e.taskId, e.status);
    if (e.type === 'attempt_finished') cost = e.totalCostUsd;
    if (e.type === 'run_finished') {
      finished = e;
      halted = undefined;
    } else if (e.type === 'run_paused' || e.type === 'run_interrupted') {
      halted = e.type === 'run_paused' ? 'paused' : 'interrupted';
      cost = e.totalCostUsd;
    } else if (e.type === 'run_resumed') {
      finished = undefined;
      halted = undefined;
    }
  }
  const tasks = { done: 0, failed: 0, blocked: 0, stopped: 0 };
  for (const s of lastTaskStatus.values()) tasks[s === 'conflict' || s === 'skipped' ? 'failed' : s] += 1;
  const summary: RunSummary = {
    id,
    kind: first.kind,
    status: finished ? finished.status : id === activeRunId ? 'running' : (halted ?? 'incomplete'),
    startedAt: first.ts,
    totalCostUsd: round(finished ? finished.totalCostUsd : cost),
    tasks,
  };
  if (first.mode) summary.mode = first.mode;
  if (first.change) summary.change = first.change;
  if (first.model) summary.model = first.model;
  if (finished) {
    summary.finishedAt = finished.ts;
    summary.durationMs = Math.max(0, Date.parse(finished.ts) - Date.parse(first.ts));
  }
  return summary;
}

function localDayStart(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Today / last 7 days (including today) / all time, by local calendar date of `now`. */
export function costTotals(runs: RunSummary[], now: Date): CostTotals {
  const today = localDayStart(now);
  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime();
  const totals = { today: 0, last7Days: 0, allTime: 0 };
  for (const r of runs) {
    const t = Date.parse(r.startedAt);
    totals.allTime += r.totalCostUsd;
    if (t >= weekStart) totals.last7Days += r.totalCostUsd;
    if (t >= today) totals.today += r.totalCostUsd;
  }
  return { today: round(totals.today), last7Days: round(totals.last7Days), allTime: round(totals.allTime) };
}

export async function readHistory(
  root: string,
  options: { activeRunId?: string | undefined; now?: Date } = {},
): Promise<{ runs: RunSummary[]; totals: CostTotals }> {
  let names: string[];
  try {
    names = (await readdir(runsDir(root))).filter((n) => n.endsWith('.jsonl'));
  } catch {
    names = [];
  }
  const runs: RunSummary[] = [];
  for (const name of names) {
    const id = name.slice(0, -'.jsonl'.length);
    if (!SAFE_ID.test(id)) continue;
    try {
      const summary = summarize(id, parseLines(await readFile(path.join(runsDir(root), name), 'utf8')), options.activeRunId);
      if (summary) runs.push(summary);
    } catch {
      // unreadable file: skip
    }
  }
  runs.sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
  const capped = runs.slice(0, MAX_HISTORY);
  return { runs: capped, totals: costTotals(capped, options.now ?? new Date()) };
}

/** Every event of a past run, in file order. */
export async function readRunLog(root: string, id: string): Promise<RunEvent[]> {
  if (!SAFE_ID.test(id)) throw new RunNotFoundError(`Run not found: ${id}`);
  try {
    return parseLines(await readFile(path.join(runsDir(root), `${id}.jsonl`), 'utf8'));
  } catch {
    throw new RunNotFoundError(`Run not found: ${id}`);
  }
}
