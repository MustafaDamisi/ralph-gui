import type { RunEvent, RunKind, RunMode } from '../../src/core/events.js';

export type { RunEvent, RunKind, RunMode };

export interface TaskInfo {
  id: string;
  title: string;
  done: boolean;
  line: number;
  body: string;
  section?: string;
}

export interface ValidatorInfo {
  id: string;
  command: string;
}

export interface WorkspaceInfo {
  root: string;
  hasOpenSpec: boolean;
  changes: string[];
  config: {
    allowedTools: string[];
    model?: string;
    maxAttemptsPerTask: number;
    runBudgetUsd: number;
    checkpointCommits: boolean;
    validators: ValidatorInfo[];
  };
  activeRun?: { id: string; kind: RunKind } | null;
}

export interface ChangeInfo {
  name: string;
  proposal: string | null;
  tasksMd: string;
  tasks: TaskInfo[];
  specs: Array<{ path: string; content: string }>;
}

export interface EventSourceLike {
  onmessage: ((event: { data: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  close(): void;
}

export type EventSourceCtor = new (url: string) => EventSourceLike;
export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApiDeps {
  fetch?: FetchFn;
  EventSource?: EventSourceCtor;
}

export class ApiError extends Error {
  override name = 'ApiError';
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface Api {
  getWorkspace(): Promise<WorkspaceInfo>;
  initWorkspace(): Promise<WorkspaceInfo>;
  getChange(name: string): Promise<ChangeInfo>;
  saveFile(change: string, path: string, content: string): Promise<void>;
  startPlan(idea: string): Promise<{ runId: string }>;
  startRun(change: string, taskIds: string[], mode: RunMode): Promise<{ runId: string }>;
  startValidate(): Promise<{ runId: string }>;
  stopRun(runId: string): Promise<void>;
  /** Streams a run's events; returns a function that closes the stream. Closes itself after run_finished. */
  subscribe(runId: string, onEvent: (event: RunEvent) => void): () => void;
}

export function createApi(deps: ApiDeps = {}): Api {
  const doFetch: FetchFn = deps.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const ES: EventSourceCtor | undefined = deps.EventSource ?? (globalThis.EventSource as unknown as EventSourceCtor | undefined);

  async function request<T>(url: string, init?: RequestInit): Promise<T> {
    const res = await doFetch(url, init);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok) {
      const message =
        typeof body === 'object' && body !== null && 'error' in body && typeof (body as { error: unknown }).error === 'string'
          ? (body as { error: string }).error
          : `Request failed (${res.status})`;
      throw new ApiError(message, res.status);
    }
    return body as T;
  }

  const send = <T>(method: string, url: string, payload?: unknown): Promise<T> =>
    request<T>(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload ?? {}),
    });

  return {
    getWorkspace: () => request<WorkspaceInfo>('/api/workspace'),
    initWorkspace: () => send<WorkspaceInfo>('POST', '/api/workspace/init'),
    getChange: (name) => request<ChangeInfo>(`/api/changes/${encodeURIComponent(name)}`),
    saveFile: async (change, path, content) => {
      await send('PUT', `/api/changes/${encodeURIComponent(change)}/files`, { path, content });
    },
    startPlan: (idea) => send('POST', '/api/plan', { idea }),
    startRun: (change, taskIds, mode) => send('POST', '/api/runs', { change, taskIds, mode }),
    startValidate: () => send('POST', '/api/validate'),
    stopRun: async (runId) => {
      await send('POST', `/api/runs/${encodeURIComponent(runId)}/stop`);
    },
    subscribe(runId, onEvent) {
      if (!ES) throw new Error('EventSource is not available');
      const source = new ES(`/api/runs/${encodeURIComponent(runId)}/events`);
      let closed = false;
      const close = (): void => {
        if (closed) return;
        closed = true;
        source.close();
      };
      source.onmessage = (msg) => {
        let event: RunEvent;
        try {
          event = JSON.parse(msg.data) as RunEvent;
        } catch {
          return;
        }
        onEvent(event);
        // The server ends the stream after run_finished; close so the browser does not reconnect.
        if (event.type === 'run_finished') close();
      };
      return close;
    },
  };
}
