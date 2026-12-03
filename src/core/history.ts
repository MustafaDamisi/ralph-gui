import { readdir, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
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
  /** One entry per task the run touched, in the order they started. */
  tasksBreakdown: TaskBreakdown[];
  /** Sums over every Claude call (reviewer included), present only when the CLI reported tokens. */
  inputTokens?: number;
  outputTokens?: number;
  /** Failed validator results in the run. */
  validatorFailures: number;
}

export interface TaskBreakdown {
  taskId: string;
  title: string;
  /** The last task_finished status, or `running` when it never finished. */
  status: string;
  attempts: number;
  /** Implementer calls only; reviewer costs are part of the run total. */
  costUsd: number;
  durationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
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
  // Normally the first event; older logs may start with a system line written before it.
  const first = events.find((e) => e.type === 'run_started');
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
  const { breakdown, inputTokens, outputTokens, validatorFailures } = breakdownOf(events);
  const summary: RunSummary = {
    id,
    kind: first.kind,
    status: finished ? finished.status : id === activeRunId ? 'running' : (halted ?? 'incomplete'),
    startedAt: first.ts,
    totalCostUsd: round(finished ? finished.totalCostUsd : cost),
    tasks,
    tasksBreakdown: breakdown,
    validatorFailures,
  };
  if (inputTokens !== undefined) summary.inputTokens = inputTokens;
  if (outputTokens !== undefined) summary.outputTokens = outputTokens;
  if (first.mode) summary.mode = first.mode;
  if (first.change) summary.change = first.change;
  if (first.model) summary.model = first.model;
  if (finished) {
    summary.finishedAt = finished.ts;
    summary.durationMs = Math.max(0, Date.parse(finished.ts) - Date.parse(first.ts));
  }
  return summary;
}

const addTokens = (sum: number | undefined, n: number | undefined): number | undefined => (n === undefined ? sum : (sum ?? 0) + n);

/** Per-task cost, attempts, duration and tokens, plus run-level token sums, from the log events. */
function breakdownOf(events: RunEvent[]): { breakdown: TaskBreakdown[]; inputTokens?: number; outputTokens?: number; validatorFailures: number } {
  const byTask = new Map<string, TaskBreakdown & { start?: string; end?: string }>();
  const entry = (taskId: string): TaskBreakdown & { start?: string; end?: string } => {
    let e = byTask.get(taskId);
    if (!e) {
      e = { taskId, title: '', status: 'running', attempts: 0, costUsd: 0 };
      byTask.set(taskId, e);
    }
    return e;
  };
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let validatorFailures = 0;
  for (const e of events) {
    switch (e.type) {
      case 'task_started': {
        const t = entry(e.taskId);
        t.title = e.title;
        t.start ??= e.ts;
        break;
      }
      case 'attempt_started':
        if (e.taskId) entry(e.taskId).attempts = Math.max(entry(e.taskId).attempts, e.attempt);
        break;
      case 'attempt_finished':
        inputTokens = addTokens(inputTokens, e.inputTokens);
        outputTokens = addTokens(outputTokens, e.outputTokens);
        if (e.taskId) {
          const t = entry(e.taskId);
          t.costUsd = round(t.costUsd + e.costUsd);
          const inT = addTokens(t.inputTokens, e.inputTokens);
          const outT = addTokens(t.outputTokens, e.outputTokens);
          if (inT !== undefined) t.inputTokens = inT;
          if (outT !== undefined) t.outputTokens = outT;
        }
        break;
      case 'review_result':
        inputTokens = addTokens(inputTokens, e.inputTokens);
        outputTokens = addTokens(outputTokens, e.outputTokens);
        break;
      case 'validator_result':
        if (!e.passed) validatorFailures += 1;
        break;
      case 'task_finished': {
        const t = entry(e.taskId);
        t.status = e.status;
        t.attempts = e.attempts;
        t.end = e.ts;
        break;
      }
      default:
        break;
    }
  }
  const breakdown = [...byTask.values()].map(({ start, end, ...t }) => {
    const out: TaskBreakdown = { ...t };
    if (start && end) out.durationMs = Math.max(0, Date.parse(end) - Date.parse(start));
    return out;
  });
  return { breakdown, ...(inputTokens !== undefined ? { inputTokens } : {}), ...(outputTokens !== undefined ? { outputTokens } : {}), validatorFailures };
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

// ---------------------------------------------------------------------------
// Filtering, stats, export and delete
// ---------------------------------------------------------------------------

export const DEFAULT_PAGE = 50;
export const MAX_PAGE = 200;
export const SORT_FIELDS = ['startedAt', 'cost', 'duration'] as const;
export type SortField = (typeof SORT_FIELDS)[number];

export interface HistoryFilters {
  change?: string;
  kind?: string;
  status?: string;
  /** A model id, or "default" for runs without one. */
  model?: string;
  /** Inclusive local dates, YYYY-MM-DD. */
  from?: string;
  to?: string;
  /** Case-insensitive substring of the change, the run id or any task title. */
  q?: string;
  sort?: { field: SortField; dir: 'asc' | 'desc' };
  limit?: number;
  offset?: number;
}

export interface HistoryPage {
  runs: RunSummary[];
  totals: CostTotals;
  /** Matching runs before pagination. */
  totalCount: number;
  /** Summed cost of every matching run. */
  matchCostUsd: number;
}

/** A run known from its first and last log lines only; `full` parses the whole log when needed. */
interface Candidate {
  id: string;
  quick: RunSummary;
  full: () => Promise<RunSummary>;
}

/** The run_started event among the first few lines (a system line may come before it in older logs). */
function firstRunStarted(text: string): Extract<RunEvent, { type: 'run_started' }> | undefined {
  let start = 0;
  for (let i = 0; i < 10 && start < text.length; i++) {
    const end = text.indexOf('\n', start);
    const e = parseOne(text.slice(start, end === -1 ? undefined : end));
    if (e?.type === 'run_started') return e;
    if (end === -1) break;
    start = end + 1;
  }
  return undefined;
}

function lastLine(text: string): string | undefined {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i]!.trim() !== '') return lines[i];
  return undefined;
}

function parseOne(line: string | undefined): RunEvent | undefined {
  if (!line) return undefined;
  try {
    const v: unknown = JSON.parse(line);
    return typeof v === 'object' && v !== null && typeof (v as { type?: unknown }).type === 'string' ? (v as RunEvent) : undefined;
  } catch {
    return undefined;
  }
}

/** Reads every run log, but parses only the first and last line unless the full summary is needed. */
async function candidates(root: string, activeRunId?: string): Promise<Candidate[]> {
  let names: string[];
  try {
    names = (await readdir(runsDir(root))).filter((n) => n.endsWith('.jsonl'));
  } catch {
    return [];
  }
  // Read every log at once; only the first and last lines are parsed below.
  const texts = await Promise.all(
    names.map(async (name) => {
      const id = name.slice(0, -'.jsonl'.length);
      if (!SAFE_ID.test(id)) return undefined;
      try {
        return { id, text: await readFile(path.join(runsDir(root), name), 'utf8') };
      } catch {
        return undefined;
      }
    }),
  );
  const out: Candidate[] = [];
  for (const entry of texts) {
    if (!entry) continue;
    const { id, text } = entry;
    const first = firstRunStarted(text);
    if (!first) continue;
    const last = parseOne(lastLine(text));
    let full: RunSummary | undefined;
    const fullSummary = async (): Promise<RunSummary> => (full ??= summarize(id, parseLines(text), activeRunId)!);
    // Logs that do not end with a final event (active, resumed, cut off) are summarized fully right away.
    if (!last || (last.type !== 'run_finished' && last.type !== 'run_paused' && last.type !== 'run_interrupted') || id === activeRunId) {
      const s = await fullSummary();
      out.push({ id, quick: s, full: fullSummary });
      continue;
    }
    const quick: RunSummary = {
      id,
      kind: first.kind,
      status: last.type === 'run_finished' ? last.status : last.type === 'run_paused' ? 'paused' : 'interrupted',
      startedAt: first.ts,
      totalCostUsd: round(last.totalCostUsd),
      tasks: { done: 0, failed: 0, blocked: 0, stopped: 0 },
      tasksBreakdown: [],
      validatorFailures: 0,
    };
    if (first.mode) quick.mode = first.mode;
    if (first.change) quick.change = first.change;
    if (first.model) quick.model = first.model;
    if (last.type === 'run_finished') {
      quick.finishedAt = last.ts;
      quick.durationMs = Math.max(0, Date.parse(last.ts) - Date.parse(first.ts));
    }
    out.push({ id, quick, full: fullSummary });
  }
  return out;
}

function localDate(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The runs matching every filter, newest first (or as sorted); full summaries are built only where needed. */
async function matching(root: string, filters: HistoryFilters, activeRunId?: string, preloaded?: Candidate[]): Promise<Candidate[]> {
  const q = filters.q?.trim().toLowerCase();
  const all = preloaded ?? (await candidates(root, activeRunId));
  const out: Candidate[] = [];
  for (const c of all) {
    const s = c.quick;
    if (filters.change && s.change !== filters.change) continue;
    if (filters.kind && s.kind !== filters.kind) continue;
    if (filters.status && s.status !== filters.status) continue;
    if (filters.model && (s.model ?? 'default') !== filters.model) continue;
    if (filters.from && localDate(s.startedAt) < filters.from) continue;
    if (filters.to && localDate(s.startedAt) > filters.to) continue;
    if (q) {
      const cheap = c.id.toLowerCase().includes(q) || (s.change ?? '').toLowerCase().includes(q);
      if (!cheap && !(await c.full()).tasksBreakdown.some((t) => t.title.toLowerCase().includes(q))) continue;
    }
    out.push(c);
  }
  const { field, dir } = filters.sort ?? { field: 'startedAt', dir: 'desc' };
  const key = (s: RunSummary): number => (field === 'cost' ? s.totalCostUsd : field === 'duration' ? (s.durationMs ?? -1) : Date.parse(s.startedAt));
  out.sort((a, b) => (dir === 'asc' ? 1 : -1) * (key(a.quick) - key(b.quick)) || (a.quick.startedAt < b.quick.startedAt ? 1 : -1));
  return out;
}

/** Filtered, sorted, paginated history; full summaries (task breakdown) for the returned page only. */
export async function queryHistory(root: string, filters: HistoryFilters = {}, options: { activeRunId?: string | undefined; now?: Date } = {}): Promise<HistoryPage> {
  const all = await candidates(root, options.activeRunId);
  const totals = costTotals(
    all.map((c) => c.quick),
    options.now ?? new Date(),
  );
  const matches = await matching(root, filters, options.activeRunId, all);
  const offset = Math.max(0, filters.offset ?? 0);
  const limit = Math.min(MAX_PAGE, Math.max(1, filters.limit ?? DEFAULT_PAGE));
  const page = await Promise.all(matches.slice(offset, offset + limit).map((c) => c.full()));
  return { runs: page, totals, totalCount: matches.length, matchCostUsd: round(matches.reduce((sum, c) => sum + c.quick.totalCostUsd, 0)) };
}

export interface HistoryStats {
  totalRuns: number;
  /** Completed runs out of runs that ended (not running, paused or interrupted); null when none ended. */
  successRate: number | null;
  /** Total cost divided by completed (done) tasks; null when no task was done. */
  avgCostPerTask: number | null;
  avgDurationMs: number | null;
  totalCostUsd: number;
  byModel: Record<string, { runs: number; costUsd: number }>;
  byChange: Record<string, { runs: number; costUsd: number }>;
  byStatus: Record<string, number>;
}

const OPEN_STATUSES = new Set(['running', 'paused', 'interrupted', 'incomplete']);

export async function historyStats(root: string, filters: HistoryFilters = {}, options: { activeRunId?: string | undefined } = {}): Promise<HistoryStats> {
  const runs = await Promise.all((await matching(root, { ...filters, limit: undefined, offset: undefined }, options.activeRunId)).map((c) => c.full()));
  const ended = runs.filter((r) => !OPEN_STATUSES.has(r.status));
  const done = runs.reduce((n, r) => n + r.tasks.done, 0);
  const cost = runs.reduce((n, r) => n + r.totalCostUsd, 0);
  const durations = runs.map((r) => r.durationMs).filter((d): d is number => d !== undefined);
  const group = (key: (r: RunSummary) => string): Record<string, { runs: number; costUsd: number }> => {
    const out: Record<string, { runs: number; costUsd: number }> = {};
    for (const r of runs) {
      const k = key(r);
      const g = (out[k] ??= { runs: 0, costUsd: 0 });
      g.runs += 1;
      g.costUsd = round(g.costUsd + r.totalCostUsd);
    }
    return out;
  };
  const byStatus: Record<string, number> = {};
  for (const r of runs) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  return {
    totalRuns: runs.length,
    successRate: ended.length > 0 ? round(ended.filter((r) => r.status === 'completed').length / ended.length) : null,
    avgCostPerTask: done > 0 ? round(cost / done) : null,
    avgDurationMs: durations.length > 0 ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null,
    totalCostUsd: round(cost),
    byModel: group((r) => r.model ?? 'default'),
    byChange: group((r) => r.change ?? '(none)'),
    byStatus,
  };
}

export const CSV_HEADER = ['runId', 'change', 'kind', 'model', 'status', 'startedAt', 'taskId', 'taskTitle', 'taskStatus', 'attempts', 'costUsd', 'inputTokens', 'outputTokens', 'durationMs'] as const;

/** RFC 4180: quote fields containing a comma, quote, CR or LF; double inner quotes. */
export function csvField(value: string | number | undefined): string {
  const s = value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One row per task (one row with empty task columns for runs without tasks), CRLF line ends. */
export function historyCsv(runs: RunSummary[]): string {
  const rows: string[] = [CSV_HEADER.join(',')];
  for (const r of runs) {
    const base = [r.id, r.change, r.kind, r.model ?? 'default', r.status, r.startedAt];
    if (r.tasksBreakdown.length === 0) {
      rows.push([...base, '', '', '', '', r.totalCostUsd, r.inputTokens, r.outputTokens, r.durationMs].map(csvField).join(','));
      continue;
    }
    for (const t of r.tasksBreakdown) {
      rows.push([...base, t.taskId, t.title, t.status, t.attempts, t.costUsd, t.inputTokens, t.outputTokens, t.durationMs].map(csvField).join(','));
    }
  }
  return `${rows.join('\r\n')}\r\n`;
}

/** Every matching run with its full summary, for export (newest first, at most 10,000). */
export async function exportHistory(root: string, filters: HistoryFilters = {}, options: { activeRunId?: string | undefined } = {}): Promise<RunSummary[]> {
  const matches = await matching(root, filters, options.activeRunId);
  return Promise.all(matches.slice(0, 10_000).map((c) => c.full()));
}

/** Deletes a run's log and state file only (never branches, review sessions or source). */
export async function deleteRun(root: string, id: string): Promise<void> {
  const log = path.join(runsDir(root), `${id}.jsonl`);
  if (!SAFE_ID.test(id) || !existsSync(log)) throw new RunNotFoundError(`Run not found: ${id}`);
  await rm(log, { force: true });
  await rm(path.join(runsDir(root), `${id}.state.json`), { force: true });
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes the log and state file of runs that started more than `retentionDays` ago, except paused
 * or interrupted runs (they can still be resumed). 0 keeps everything. Returns the deleted ids.
 * Only runs when the user asks (never on a timer).
 */
export async function pruneRuns(root: string, retentionDays: number, now: number = Date.now()): Promise<string[]> {
  if (retentionDays <= 0) return [];
  let names: string[];
  try {
    names = (await readdir(runsDir(root))).filter((n) => n.endsWith('.jsonl'));
  } catch {
    return [];
  }
  const cutoff = now - retentionDays * DAY_MS;
  const deleted: string[] = [];
  for (const name of names) {
    const id = name.slice(0, -'.jsonl'.length);
    if (!SAFE_ID.test(id)) continue;
    let text: string;
    try {
      text = await readFile(path.join(runsDir(root), name), 'utf8');
    } catch {
      continue;
    }
    const first = firstRunStarted(text);
    const started = first ? Date.parse(first.ts) : Number.NaN;
    if (!Number.isFinite(started) || started >= cutoff) continue;
    const state = await readFile(path.join(runsDir(root), `${id}.state.json`), 'utf8').catch(() => undefined);
    if (state && /"status":\s*"(paused|interrupted)"/.test(state)) continue;
    await deleteRun(root, id);
    deleted.push(id);
  }
  return deleted;
}
