/**
 * Persistent implement-run state (`.ralph/runs/<runId>.state.json`): everything a paused or
 * interrupted run needs to resume, and nothing else (no prompts, no Claude output).
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { RalphConfig, ReviewerMode, Validator } from './config.js';
import { runLogPath, type RunMode, type TaskStatus } from './events.js';
import type { ValidatorFailure } from './prompts.js';
import { tasksPath } from './change.js';

export type RunStateStatus = 'running' | 'paused' | 'interrupted' | 'finished';
export type FinalTaskStatus = Exclude<TaskStatus, 'running' | 'stopped'>;

export const FAILURE_KEEP_CHARS = 4000;
export const INTERRUPTED_REASON = 'server stopped while the run was active';

export interface ConfigSnapshot {
  runBudgetUsd: number;
  maxAttemptsPerTask: number;
  maxConflictRetries: number;
  failFastValidators: boolean;
  validators: Validator[];
  reviewer: ReviewerMode;
  reviewerModel?: string;
  allowedTools: string[];
}

export interface RunState {
  runId: string;
  kind: 'implement';
  status: RunStateStatus;
  change: string;
  taskIds: string[];
  mode: RunMode;
  model?: string;
  agents: number;
  reviewerNote?: string;
  /** Run-only instructions from the Implement screen. */
  extraInstructions?: string;
  configSnapshot: ConfigSnapshot;
  totalCostUsd: number;
  /** Final statuses only; tasks that are missing here (or were paused) still have to run. */
  taskStatus: Record<string, FinalTaskStatus>;
  /** Counted attempts per task (an attempt killed by "Pause now" is not counted). */
  attempts: Record<string, number>;
  conflicts: Record<string, number>;
  /** Last validator failures per task (output tail only), fed back into the next attempt. */
  lastFailure?: Record<string, ValidatorFailure[]>;
  sessionId?: string;
  branch?: string;
  baseBranch?: string;
  lastGoodCommit?: string;
  tasksHash: string;
  createdAt: string;
  updatedAt: string;
}

export class RunStateError extends Error {
  override name = 'RunStateError';
  constructor(
    message: string,
    readonly code: 'not_found' | 'corrupt',
  ) {
    super(message);
  }
}

const SAFE_ID = /^[A-Za-z0-9._-]+$/;

export function isSafeRunId(id: string): boolean {
  return SAFE_ID.test(id) && id !== '.' && id !== '..';
}

export function runStatePath(root: string, runId: string): string {
  return path.join(root, '.ralph', 'runs', `${runId}.state.json`);
}

export function snapshotConfig(config: RalphConfig): ConfigSnapshot {
  return {
    runBudgetUsd: config.runBudgetUsd,
    maxAttemptsPerTask: config.maxAttemptsPerTask,
    maxConflictRetries: config.maxConflictRetries,
    failFastValidators: config.failFastValidators,
    validators: config.validators,
    reviewer: config.reviewer,
    ...(config.reviewerModel ? { reviewerModel: config.reviewerModel } : {}),
    allowedTools: config.allowedTools,
  };
}

/** Today's config with the limits, validators and tools the run started with. */
export function applySnapshot(config: RalphConfig, snapshot: ConfigSnapshot): RalphConfig {
  const { reviewerModel, ...rest } = snapshot;
  const merged: RalphConfig = { ...config, ...rest };
  if (reviewerModel) merged.reviewerModel = reviewerModel;
  else delete merged.reviewerModel;
  return merged;
}

/** SHA-256 of tasks.md with every checkbox normalized, so ticking boxes does not change it. */
export function tasksHash(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, '\n').replace(/^(\s*[-*]\s+)\[[ xX]\]/gm, '$1[ ]');
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export function tasksHashOf(root: string, change: string): string {
  try {
    return tasksHash(readFileSync(tasksPath(root, change), 'utf8'));
  } catch {
    return '';
  }
}

/** Keeps the tail of each failure's output. */
export function trimFailures(failures: ValidatorFailure[]): ValidatorFailure[] {
  return failures.map((f) => ({ ...f, output: f.output.length > FAILURE_KEEP_CHARS ? f.output.slice(f.output.length - FAILURE_KEEP_CHARS) : f.output }));
}

/** Writes the state atomically (temp file + rename). Synchronous so saves never interleave. */
export function writeRunState(root: string, state: RunState): void {
  const file = runStatePath(root, state.runId);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  renameSync(tmp, file);
}

const REQUIRED: Array<[keyof RunState, string]> = [
  ['runId', 'string'],
  ['status', 'string'],
  ['change', 'string'],
  ['mode', 'string'],
  ['totalCostUsd', 'number'],
  ['tasksHash', 'string'],
  ['configSnapshot', 'object'],
  ['taskStatus', 'object'],
  ['attempts', 'object'],
];

export function readRunState(root: string, runId: string): RunState {
  if (!isSafeRunId(runId)) throw new RunStateError(`Run state not found: ${runId}`, 'not_found');
  const file = runStatePath(root, runId);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new RunStateError(`Run state not found: ${runId}`, 'not_found');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new RunStateError(`Run ${runId} has a corrupt state file (invalid JSON)`, 'corrupt');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new RunStateError(`Run ${runId} has a corrupt state file`, 'corrupt');
  const r = raw as Record<string, unknown>;
  for (const [key, type] of REQUIRED) {
    if (typeof r[key] !== type || r[key] === null) throw new RunStateError(`Run ${runId} has a corrupt state file (missing ${key})`, 'corrupt');
  }
  if (!Array.isArray(r.taskIds)) throw new RunStateError(`Run ${runId} has a corrupt state file (missing taskIds)`, 'corrupt');
  const state = raw as RunState;
  return { ...state, kind: 'implement', agents: typeof state.agents === 'number' ? state.agents : 1, conflicts: state.conflicts ?? {} };
}

/** Every readable state file of the repo; corrupt ones are skipped. */
export function listRunStates(root: string): RunState[] {
  const dir = path.join(root, '.ralph', 'runs');
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.state.json'));
  } catch {
    return [];
  }
  const states: RunState[] = [];
  for (const name of names) {
    try {
      states.push(readRunState(root, name.slice(0, -'.state.json'.length)));
    } catch {
      // skip corrupt or unreadable files
    }
  }
  return states;
}

export function deleteRunState(root: string, runId: string): void {
  if (!isSafeRunId(runId)) return;
  rmSync(runStatePath(root, runId), { force: true });
}

/** Number of events already in a run's log (the next event's seq). */
export function logLength(root: string, runId: string): number {
  const file = runLogPath(root, runId);
  if (!existsSync(file)) return 0;
  return readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim() !== '').length;
}

/**
 * Server start: runs still marked `running` were cut off by a crash or restart. They become
 * `interrupted` (with a `run_interrupted` log event) and are never resumed automatically.
 */
export function markInterrupted(root: string, now: () => number = Date.now): string[] {
  const marked: string[] = [];
  for (const state of listRunStates(root)) {
    if (state.status !== 'running') continue;
    const ts = new Date(now()).toISOString();
    writeRunState(root, { ...state, status: 'interrupted', updatedAt: ts });
    const event = { type: 'run_interrupted', reason: INTERRUPTED_REASON, totalCostUsd: state.totalCostUsd, runId: state.runId, seq: logLength(root, state.runId), ts };
    try {
      appendFileSync(runLogPath(root, state.runId), `${JSON.stringify(event)}\n`, 'utf8');
    } catch {
      // the state file is the source of truth; a missing log line is not fatal
    }
    marked.push(state.runId);
  }
  return marked;
}

export interface ResumableRun {
  runId: string;
  status: 'paused' | 'interrupted';
  change: string;
  mode: RunMode;
  agents: number;
  totalCostUsd: number;
  remainingBudgetUsd: number;
  updatedAt: string;
  unfinished: Array<{ taskId: string; attemptsLeft: number }>;
}

export function unfinishedTasks(state: RunState): string[] {
  return state.taskIds.filter((id) => state.taskStatus[id] === undefined);
}

/** Paused and interrupted runs, newest first. */
export function listResumable(root: string): ResumableRun[] {
  return listRunStates(root)
    .filter((s): s is RunState & { status: 'paused' | 'interrupted' } => s.status === 'paused' || s.status === 'interrupted')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((s) => ({
      runId: s.runId,
      status: s.status,
      change: s.change,
      mode: s.mode,
      agents: s.agents,
      totalCostUsd: s.totalCostUsd,
      remainingBudgetUsd: Math.max(0, Math.round((s.configSnapshot.runBudgetUsd - s.totalCostUsd) * 100) / 100),
      updatedAt: s.updatedAt,
      unfinished: unfinishedTasks(s).map((taskId) => ({ taskId, attemptsLeft: Math.max(0, s.configSnapshot.maxAttemptsPerTask - (s.attempts[taskId] ?? 0)) })),
    }));
}
