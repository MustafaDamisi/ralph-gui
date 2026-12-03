import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { Api, RunEvent } from './api.js';
import { signalRunFinished, signalRunPaused, signalRunStarted } from './signals.js';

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
  /** Set by run_paused, cleared by run_resumed. */
  paused?: boolean;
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
    case 'run_paused':
      return { ...state, paused: true, totalCostUsd: event.totalCostUsd, ...appendLines(state, `⏸ run paused ($${event.totalCostUsd.toFixed(2)} spent)`, undefined) };
    case 'run_resumed': {
      const { finished: _finished, ...rest } = state;
      void _finished;
      return {
        ...rest,
        paused: false,
        agents: event.agents,
        totalCostUsd: event.totalCostUsd,
        ...appendLines(state, `▶ run resumed ($${(event.budgetUsd - event.totalCostUsd).toFixed(2)} of the budget left)`, undefined),
      };
    }
    case 'run_finished':
      return {
        ...state,
        paused: false,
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
  /** Pause was requested; the run is finishing its current attempt. */
  pausing: boolean;
  state: RunState;
  error?: string;
  start(starter: () => Promise<{ runId: string }>): Promise<void>;
  /** Follows a run's events. `keep` keeps the current state (resuming the same run). */
  attach(runId: string, keep?: boolean, from?: number): void;
  stop(): Promise<void>;
  pause(now?: boolean): Promise<void>;
  /** Resumes a paused or interrupted run; keeps the earlier statuses when it is the run shown. */
  resume(runId: string): Promise<void>;
  /** The event stream dropped and its one automatic retry failed too. */
  lost: boolean;
  /** Re-opens the stream from the last event seen. */
  reconnect(): void;
}

/** Starts or attaches to a server run and folds its SSE events into RunState. */
export function useRun(
  api: Api,
  onFinished?: (event: Extract<RunEvent, { type: 'run_finished' }>) => void,
  onPaused?: () => void,
): UseRun {
  const [state, dispatch] = useReducer(reduceRunEvent, initialRunState);
  const [runId, setRunId] = useState<string>();
  const [running, setRunning] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [error, setError] = useState<string>();
  const [lost, setLost] = useState(false);
  const lastSeqRef = useRef(-1);
  const closeRef = useRef<(() => void) | undefined>(undefined);
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;
  const pausedRef = useRef(onPaused);
  pausedRef.current = onPaused;

  useEffect(() => () => closeRef.current?.(), []);

  const attach = useCallback(
    (id: string, keep = false, from?: number) => {
      closeRef.current?.();
      if (!keep) dispatch({ type: 'reset' });
      if (from === undefined) lastSeqRef.current = -1;
      setRunId(id);
      setRunning(true);
      setPausing(false);
      setLost(false);
      const info: { kind?: string; change?: string } = {};
      const onEvent = (event: RunEvent): void => {
        lastSeqRef.current = Math.max(lastSeqRef.current, event.seq);
        dispatch(event);
        if (event.type === 'run_started' || event.type === 'run_resumed') {
          if (event.type === 'run_started') info.kind = event.kind;
          else info.kind = 'implement';
          if (event.change) info.change = event.change;
          signalRunStarted();
        } else if (event.type === 'run_finished') {
          setRunning(false);
          setPausing(false);
          signalRunFinished(event, info);
          finishedRef.current?.(event);
        } else if (event.type === 'run_paused') {
          setRunning(false);
          setPausing(false);
          signalRunPaused();
          pausedRef.current?.();
        }
      };
      closeRef.current = api.subscribe(id, onEvent, { ...(from !== undefined ? { from } : {}), onLost: () => setLost(true) });
    },
    [api],
  );

  const reconnect = useCallback(() => {
    if (runId) attach(runId, true, lastSeqRef.current + 1);
  }, [attach, runId]);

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

  const pause = useCallback(
    async (now = false) => {
      if (!runId) return;
      try {
        await api.pauseRun(runId, now);
        setPausing(true);
      } catch (err) {
        setError((err as Error).message);
      }
    },
    [api, runId],
  );

  const resume = useCallback(
    async (id: string) => {
      setError(undefined);
      try {
        await api.resumeRun(id);
        attach(id, id === runId);
      } catch (err) {
        setError((err as Error).message);
      }
    },
    [api, attach, runId],
  );

  return { ...(runId ? { runId } : {}), running, pausing, state, ...(error ? { error } : {}), start, attach, stop, pause, resume, lost, reconnect };
}
