import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export type RunKind = 'implement' | 'plan' | 'validate' | 'archive' | 'commit-message';
export type RunMode = 'single' | 'loop';
export type TaskStatus = 'running' | 'done' | 'failed' | 'blocked' | 'stopped' | 'conflict' | 'skipped';
export type RunStatus = 'running' | 'completed' | 'failed' | 'blocked' | 'budget_exceeded' | 'stopped' | 'error' | 'paused' | 'interrupted';
/** Statuses a run_finished event can carry (a paused run emits run_paused instead). */
export type FinishedStatus = Exclude<RunStatus, 'running' | 'paused' | 'interrupted'>;

/** Token counts of one Claude call; each present only when the CLI reported it. */
export interface TokenFields {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
}

interface Base {
  runId: string;
  /** Sequence number within the run, starting at 0 (also used as the SSE id). */
  seq: number;
  ts: string;
}

export type RunEventBody =
  | {
      type: 'run_started';
      kind: RunKind;
      mode?: RunMode;
      change?: string;
      taskIds?: string[];
      budgetUsd?: number;
      maxAttemptsPerTask?: number;
      isolation?: 'branch' | 'none';
      sessionId?: string;
      branch?: string;
      warning?: string;
      model?: string;
      agents?: number;
    }
  | { type: 'task_started'; taskId: string; title: string }
  | { type: 'attempt_started'; taskId?: string; attempt: number }
  | { type: 'log'; text: string; stream?: 'stdout' | 'stderr' | 'system'; taskId?: string }
  | ({
      type: 'attempt_finished';
      taskId?: string;
      attempt: number;
      costUsd: number;
      totalCostUsd: number;
      exitCode: number | null;
      isError: boolean;
      /** The `--model` this call used; absent means Claude Code's default. */
      model?: string;
    } & TokenFields)
  | ({
      type: 'review_result';
      taskId: string;
      attempt: number;
      verdict: 'approve' | 'changes_requested' | 'inconclusive';
      summary: string;
      findings: Array<{ severity: 'high' | 'medium' | 'low'; file?: string; line?: number; message: string }>;
      costUsd: number;
      totalCostUsd: number;
      model?: string;
    } & TokenFields)
  | { type: 'validator_result'; id: string; command: string; passed: boolean; output: string; durationMs: number; taskId?: string }
  | { type: 'task_finished'; taskId: string; status: Exclude<TaskStatus, 'running'>; attempts: number; commit?: string; conflicts?: number }
  | { type: 'task_waiting'; taskId: string; reason: string }
  | { type: 'conflict_retry'; taskId: string; retry: number; max: number; files: string[] }
  | { type: 'run_finished'; status: FinishedStatus; totalCostUsd: number; newChanges?: string[]; error?: string }
  | { type: 'run_paused'; status: 'paused'; totalCostUsd: number }
  | {
      type: 'run_resumed';
      status: 'running';
      change: string;
      taskIds: string[];
      mode: RunMode;
      agents: number;
      budgetUsd: number;
      totalCostUsd: number;
      maxAttemptsPerTask: number;
      model?: string;
      sessionId?: string;
      branch?: string;
    }
  | { type: 'run_interrupted'; reason: string; totalCostUsd: number };

export type RunEvent = RunEventBody & Base;

export type Listener = (event: RunEvent) => void;

export function runLogPath(root: string, runId: string): string {
  return path.join(root, '.ralph', 'runs', `${runId}.jsonl`);
}

export function makeRunId(now: number): string {
  const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `${stamp}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Records a run's events: appends each one as a JSON line to `.ralph/runs/<id>.jsonl`,
 * keeps them in memory for late subscribers, and fans them out to live listeners.
 */
export class EventLog {
  readonly events: RunEvent[] = [];
  private readonly listeners = new Set<Listener>();
  private readonly file: string;

  constructor(
    root: string,
    readonly runId: string,
    private readonly now: () => number,
    /** Seq of the first event (non-zero when a resumed run appends to an existing log). */
    private readonly firstSeq = 0,
  ) {
    this.file = runLogPath(root, runId);
    mkdirSync(path.dirname(this.file), { recursive: true });
  }

  emit(body: RunEventBody): RunEvent {
    const event = { ...body, runId: this.runId, seq: this.firstSeq + this.events.length, ts: new Date(this.now()).toISOString() } as RunEvent;
    this.events.push(event);
    try {
      appendFileSync(this.file, `${JSON.stringify(event)}\n`, 'utf8');
    } catch {
      // A failing log write must never break the run itself.
    }
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch {
        // ignore listener errors
      }
    }
    return event;
  }

  /**
   * Subscribes to events. With `replayFrom`, past events with `seq >= replayFrom` are delivered
   * synchronously first, so nothing is missed or duplicated between replay and live delivery.
   */
  subscribe(fn: Listener, replayFrom?: number): () => void {
    if (replayFrom !== undefined) {
      for (const e of this.events) if (e.seq >= replayFrom) fn(e);
    }
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
}

/** Common surface of implement, plan and validate runs. */
export interface Run {
  readonly id: string;
  readonly kind: RunKind;
  readonly status: RunStatus;
  readonly events: readonly RunEvent[];
  start(): Promise<RunStatus>;
  stop(): void;
  /** Implement runs only: pause gracefully, or at once with `now`. */
  pause?(now?: boolean): void;
  subscribe(fn: Listener, replayFrom?: number): () => void;
}
