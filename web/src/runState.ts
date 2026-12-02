import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { Api, RunEvent } from './api.js';

export const MAX_LOG_LINES = 5000;

export type TaskRunStatus = 'running' | 'done' | 'failed' | 'blocked' | 'stopped';

export interface ValidatorRow {
  id: string;
  command: string;
  passed: boolean;
  output: string;
  durationMs: number;
}

export interface RunState {
  logs: string[];
  taskStatus: Record<string, TaskRunStatus>;
  currentTask?: string;
  attempt: number;
  totalCostUsd: number;
  validators: ValidatorRow[];
  finished?: Extract<RunEvent, { type: 'run_finished' }>;
}

export const initialRunState: RunState = { logs: [], taskStatus: {}, attempt: 0, totalCostUsd: 0, validators: [] };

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
      return { ...state, logs: appendLogs(state.logs, `▶ ${event.kind} run started${event.mode ? ` (${event.mode === 'loop' ? 'loop until green' : 'single pass'})` : ''}`) };
    case 'task_started':
      return {
        ...state,
        currentTask: event.taskId,
        attempt: 0,
        taskStatus: { ...state.taskStatus, [event.taskId]: 'running' },
        logs: appendLogs(state.logs, `\n━━ Task ${event.taskId}: ${event.title}`),
      };
    case 'attempt_started':
      return { ...state, attempt: event.attempt, logs: appendLogs(state.logs, `── attempt ${event.attempt}`) };
    case 'log':
      return { ...state, logs: appendLogs(state.logs, event.text) };
    case 'attempt_finished':
      return { ...state, totalCostUsd: event.totalCostUsd };
    case 'validator_result': {
      const row: ValidatorRow = { id: event.id, command: event.command, passed: event.passed, output: event.output, durationMs: event.durationMs };
      const others = state.validators.filter((v) => v.id !== event.id);
      return {
        ...state,
        validators: [...others, row],
        logs: appendLogs(state.logs, `${event.passed ? '✓' : '✗'} ${event.id} (${event.command}) ${event.passed ? 'passed' : 'failed'}`),
      };
    }
    case 'task_finished':
      return {
        ...state,
        taskStatus: { ...state.taskStatus, [event.taskId]: event.status },
        logs: appendLogs(state.logs, `━━ Task ${event.taskId}: ${event.status} after ${event.attempts} attempt(s)`),
      };
    case 'run_finished':
      return {
        ...state,
        finished: event,
        totalCostUsd: event.totalCostUsd,
        logs: appendLogs(state.logs, `■ run ${event.status}${event.error ? `: ${event.error}` : ''}`),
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
