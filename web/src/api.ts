import type { RunEvent, RunKind, RunMode } from '../../src/core/events.js';
import type { CostTotals, RunSummary } from '../../src/core/history.js';
import type { Overview } from '../../src/core/overview.js';
import type { RecentEntry } from '../../src/core/recent.js';
import type { SpecDetails, SpecSummary } from '../../src/core/spec-index.js';

export type { CostTotals, Overview, RecentEntry, RunSummary, SpecDetails, SpecSummary };

export interface HistoryInfo {
  runs: RunSummary[];
  totals: CostTotals;
}

export interface ConfigValues {
  allowedTools?: string[];
  model?: string;
  maxAttemptsPerTask?: number;
  runBudgetUsd?: number;
  checkpointCommits?: boolean;
  isolation?: 'branch' | 'none';
  validators?: ValidatorInfo[];
}

export interface ConfigInfo {
  values: ConfigValues;
  effective: WorkspaceInfo['config'] | null;
  defaults: Required<Omit<ConfigValues, 'model' | 'validators'>> & { model?: string };
  detectedValidators: ValidatorInfo[];
  warnings: string[];
  error?: string;
}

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
    isolation: 'branch' | 'none';
    validators: ValidatorInfo[];
  };
  activeRun?: { id: string; kind: RunKind } | null;
  /** Effective isolation: `none` when configured so or when the folder is not a git repo. */
  isolation?: 'branch' | 'none';
  pendingReview?: { id: string; branch: string; baseBranch: string } | null;
}

export type Decision = 'pending' | 'accepted' | 'rejected';

export interface ReviewTaskInfo {
  taskId: string;
  title: string;
  change: string;
  commit: string;
  decision: Decision;
  files: Array<{ path: string; additions: number; deletions: number }>;
}

export interface ReviewInfo {
  id: string;
  branch: string;
  baseBranch: string;
  baseCommit: string;
  status: 'pending' | 'merged' | 'discarded';
  tasks: ReviewTaskInfo[];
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
  getReview(id: string): Promise<ReviewInfo>;
  getTaskDiff(id: string, taskId: string): Promise<string>;
  acceptTask(id: string, taskId: string): Promise<ReviewInfo>;
  rejectTask(id: string, taskId: string): Promise<ReviewInfo>;
  retryTask(id: string, taskId: string, note: string, mode: RunMode): Promise<{ runId: string }>;
  mergeReview(id: string): Promise<ReviewInfo>;
  discardReview(id: string): Promise<ReviewInfo>;
  getRecent(): Promise<RecentEntry[]>;
  openWorkspace(path: string): Promise<WorkspaceInfo>;
  getOverview(): Promise<Overview>;
  getHistory(): Promise<HistoryInfo>;
  getRunLog(id: string): Promise<RunEvent[]>;
  getConfig(): Promise<ConfigInfo>;
  saveConfig(values: ConfigValues): Promise<ConfigInfo>;
  listSpecs(): Promise<SpecSummary[]>;
  getSpec(domain: string): Promise<SpecDetails & { content: string }>;
  archiveChange(name: string, allowOpen: string[]): Promise<{ runId: string }>;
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
    getReview: (id) => request<ReviewInfo>(`/api/reviews/${encodeURIComponent(id)}`),
    getTaskDiff: async (id, taskId) =>
      (await request<{ text: string }>(`/api/reviews/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/diff`)).text,
    acceptTask: (id, taskId) => send('POST', `/api/reviews/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/accept`),
    rejectTask: (id, taskId) => send('POST', `/api/reviews/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/reject`),
    retryTask: (id, taskId, note, mode) =>
      send('POST', `/api/reviews/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/retry`, { note, mode }),
    mergeReview: (id) => send('POST', `/api/reviews/${encodeURIComponent(id)}/merge`),
    discardReview: (id) => send('POST', `/api/reviews/${encodeURIComponent(id)}/discard`),
    getRecent: () => request<RecentEntry[]>('/api/recent'),
    openWorkspace: (path) => send('POST', '/api/workspace/open', { path }),
    getOverview: () => request<Overview>('/api/overview'),
    getHistory: () => request<HistoryInfo>('/api/history'),
    getRunLog: async (id) => (await request<{ events: RunEvent[] }>(`/api/runs/${encodeURIComponent(id)}/log`)).events,
    getConfig: () => request<ConfigInfo>('/api/config'),
    saveConfig: (values) => send('PUT', '/api/config', values),
    listSpecs: () => request<SpecSummary[]>('/api/specs'),
    getSpec: (domain) => request<SpecDetails & { content: string }>(`/api/specs/${encodeURIComponent(domain)}`),
    archiveChange: (name, allowOpen) => send('POST', `/api/changes/${encodeURIComponent(name)}/archive`, { allowOpen }),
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
