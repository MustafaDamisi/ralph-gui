import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { Api, RunEvent } from './api.js';

export const MAX_LOG_LINES = 5000;

export type TaskRunStatus = 'running' | 'done' | 'failed' | 'blocked' | 'stopped' | 'conflict' | 'skipped';

export interface ValidatorRow {
  id: string;
  command: string;
  passed: boolean;
  output: string;
  durationMs: number;
}

export interface RunState {
  logs: string[];
  /** The same lines tagged with the task they belong to (for parallel runs). */
  entries: LogEntry[];
  taskStatus: Record<string, TaskRunStatus>;
  currentTask?: string;
  attempt: number;
  totalCostUsd: number;
  validators: ValidatorRow[];
  /** Agents of the run (from run_started). */
  agents?: number;
  /** Why a task is held back (from task_waiting), until it starts. */
  waiting: Record<string, string>;
  /** Landing conflicts per task. */
  conflicts: Record<string, number>;
  finished?: Extract<RunEvent, { type: 'run_finished' }>;
}

export interface LogEntry {
  text: string;
  taskId?: string;
}

export const initialRunState: RunState = { logs: [], entries: [], taskStatus: {}, attempt: 0, totalCostUsd: 0, validators: [], waiting: {}, conflicts: {} };

function taskIdOf(event: RunEvent): string | undefined {
  return 'taskId' in event && typeof event.taskId === 'string' ? event.taskId : undefined;
}

/** Appends lines to both the plain log and the task-tagged entries, each capped at MAX_LOG_LINES. */
function appendLines(state: RunState, text: string, taskId: string | undefined): Pick<RunState, 'logs' | 'entries'> {
  const added = text.split(/\r?\n/).map((line) => (taskId ? { text: line, taskId } : { text: line }));
  const entries = state.entries.concat(added);
  return { logs: appendLogs(state.logs, text), entries: entries.length > MAX_LOG_LINES ? entries.slice(entries.length - MAX_LOG_LINES) : entries };
}

function appendLogs(logs: string[], text: string): string[] {
  const lines = text.split(/\r?\n/);
  const next = logs.concat(lines);
  return next.length > MAX_LOG_LINES ? next.slice(next.length - MAX_LOG_LINES) : next;
}

export function reduceRunEvent(state: RunState, event: RunEvent | { type: 'reset' }): RunState {
  switch (event.type) {
    case 'reset':
      return initialRunState;
    case 'run_started':
      return { ...state, ...(event.agents !== undefined ? { agents: event.agents } : {}), ...appendLines(state, `▶ ${event.kind} run started${event.mode ? ` (${event.mode === 'loop' ? 'loop until green' : 'single pass'})` : ''}`, taskIdOf(event)) };
    case 'task_started':
      return {
        ...state,
        currentTask: event.taskId,
        attempt: 0,
        taskStatus: { ...state.taskStatus, [event.taskId]: 'running' },
        waiting: Object.fromEntries(Object.entries(state.waiting).filter(([id]) => id !== event.taskId)),
        ...appendLines(state, `\n━━ Task ${event.taskId}: ${event.title}`, taskIdOf(event)),
      };
    case 'attempt_started':
      return { ...state, attempt: event.attempt, ...appendLines(state, `── attempt ${event.attempt}`, taskIdOf(event)) };
    case 'log':
      return { ...state, ...appendLines(state, event.text, taskIdOf(event)) };
    case 'attempt_finished':
      return { ...state, totalCostUsd: event.totalCostUsd };
    case 'validator_result': {
      const row: ValidatorRow = { id: event.id, command: event.command, passed: event.passed, output: event.output, durationMs: event.durationMs };
      const others = state.validators.filter((v) => v.id !== event.id);
      return {
        ...state,
        validators: [...others, row],
        ...appendLines(state, `${event.passed ? '✓' : '✗'} ${event.id} (${event.command}) ${event.passed ? 'passed' : 'failed'}`, taskIdOf(event)),
      };
    }
    case 'review_result': {
      const counts = (['high', 'medium', 'low'] as const)
        .map((sev) => [sev, event.findings.filter((f) => f.severity === sev).length] as const)
        .filter(([, n]) => n > 0)
        .map(([sev, n]) => `${n} ${sev}`);
      const what = event.verdict === 'approve' ? 'approved' : event.verdict === 'changes_requested' ? 'changes requested' : 'inconclusive';
      return {
        ...state,
        totalCostUsd: event.totalCostUsd,
        ...appendLines(state, `Review ${event.taskId} (attempt ${event.attempt}): ${[what, ...counts].join(', ')}`, taskIdOf(event)),
      };
    }
    case 'task_waiting':
      return { ...state, waiting: { ...state.waiting, [event.taskId]: event.reason }, ...appendLines(state, `${event.taskId} waiting (${event.reason})`, event.taskId) };
    case 'conflict_retry':
      return {
        ...state,
        conflicts: { ...state.conflicts, [event.taskId]: event.retry },
        ...appendLines(state, `Resolving conflict for ${event.taskId} (retry ${event.retry} of ${event.max}): ${event.files.join(', ') || 'applied cleanly'}`, event.taskId),
      };
    case 'task_finished':
      return {
        ...state,
        taskStatus: { ...state.taskStatus, [event.taskId]: event.status },
        conflicts: event.conflicts ? { ...state.conflicts, [event.taskId]: event.conflicts } : state.conflicts,
        ...appendLines(state, `━━ Task ${event.taskId}: ${event.status} after ${event.attempts} attempt(s)`, taskIdOf(event)),
      };
    case 'run_finished':
      return {
        ...state,
        finished: event,
        totalCostUsd: event.totalCostUsd,
        ...appendLines(state, `■ run ${event.status}${event.error ? `: ${event.error}` : ''}`, taskIdOf(event)),
      };
    default:
      return state;
  }
}

export interface UseRun {
  runId?: string;
  running: boolean;
  state: RunState;
  error?: string;
  start(starter: () => Promise<{ runId: string }>): Promise<void>;
  attach(runId: string): void;
  stop(): Promise<void>;
}

/** Starts or attaches to a server run and folds its SSE events into RunState. */
export function useRun(api: Api, onFinished?: (event: Extract<RunEvent, { type: 'run_finished' }>) => void): UseRun {
  const [state, dispatch] = useReducer(reduceRunEvent, initialRunState);
  const [runId, setRunId] = useState<string>();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();
  const closeRef = useRef<(() => void) | undefined>(undefined);
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;

  useEffect(() => () => closeRef.current?.(), []);

  const attach = useCallback(
    (id: string) => {
      closeRef.current?.();
      dispatch({ type: 'reset' });
      setRunId(id);
      setRunning(true);
      closeRef.current = api.subscribe(id, (event) => {
        dispatch(event);
        if (event.type === 'run_finished') {
          setRunning(false);
          finishedRef.current?.(event);
        }
      });
    },
    [api],
  );

  const start = useCallback(
    async (starter: () => Promise<{ runId: string }>) => {
      setError(undefined);
      try {
        const { runId: id } = await starter();
        attach(id);
      } catch (err) {
        setError((err as Error).message);
      }
    },
    [attach],
  );

  const stop = useCallback(async () => {
    if (!runId) return;
    try {
      await api.stopRun(runId);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [api, runId]);

  return { ...(runId ? { runId } : {}), running, state, ...(error ? { error } : {}), start, attach, stop };
}
