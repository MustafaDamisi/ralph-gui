import type { RunEvent, RunKind, RunMode } from '../../src/core/events.js';
import type { ResumableRun, RunState as SavedRunState } from '../../src/core/run-state.js';
import type { DetectedLanguage, KnownLanguage, ProjectLanguage } from '../../src/core/language-names.js';
import type { CostTotals, RunSummary } from '../../src/core/history.js';
import type { Overview } from '../../src/core/overview.js';
import type { RecentEntry } from '../../src/core/recent.js';
import type { SpecDetails, SpecSummary } from '../../src/core/spec-index.js';

export type { CostTotals, Overview, RecentEntry, RunSummary, SpecDetails, SpecSummary };

export interface HistoryInfo {
  runs: RunSummary[];
  totals: CostTotals;
  /** Matching runs before pagination (older servers may omit it). */
  totalCount?: number;
  /** Summed cost of every matching run. */
  matchCostUsd?: number;
}

/** History filters, sort ("cost:desc") and page, sent as query parameters; empty values are left out. */
export interface HistoryQuery {
  q?: string;
  change?: string;
  kind?: string;
  status?: string;
  model?: string;
  from?: string;
  to?: string;
  sort?: string;
  limit?: number;
  offset?: number;
}

export interface HistoryStatsInfo {
  totalRuns: number;
  successRate: number | null;
  avgCostPerTask: number | null;
  avgDurationMs: number | null;
  totalCostUsd: number;
  byModel: Record<string, { runs: number; costUsd: number }>;
  byChange: Record<string, { runs: number; costUsd: number }>;
  byStatus: Record<string, number>;
}

/** `?a=1&b=2` for the non-empty values, or '' when there are none. */
export function historyQueryString(query: HistoryQuery = {}): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') params.set(k, String(v));
  const s = params.toString();
  return s ? `?${s}` : '';
}

export interface ConfigValues {
  allowedTools?: string[];
  model?: string;
  maxAttemptsPerTask?: number;
  maxConflictRetries?: number;
  runBudgetUsd?: number;
  checkpointCommits?: boolean;
  isolation?: 'branch' | 'none';
  editor?: string;
  reviewer?: 'off' | 'advisory' | 'blocking';
  reviewerModel?: string;
  failFastValidators?: boolean;
  /** Load the user's MCP servers in implement/plan runs (default true). */
  loadMcpServers?: boolean;
  /** Language override; omitted means detect automatically. */
  language?: KnownLanguage;
  validators?: ValidatorInfo[];
}

export interface ConfigInfo {
  values: ConfigValues;
  effective: WorkspaceInfo['config'] | null;
  defaults: Required<Omit<ConfigValues, 'model' | 'validators' | 'reviewerModel' | 'editor' | 'reviewer' | 'maxConflictRetries' | 'failFastValidators' | 'language' | 'loadMcpServers'>> & {
    maxConflictRetries?: number;
    failFastValidators?: boolean;
    loadMcpServers?: boolean;
    model?: string;
    editor?: string;
    reviewer?: 'off' | 'advisory' | 'blocking';
  };
  detectedValidators: ValidatorInfo[];
  /** What the files at the repo root say, regardless of the override. */
  detectedLanguage?: DetectedLanguage;
  warnings: string[];
  error?: string;
}

export type { RunEvent, RunKind, RunMode, ResumableRun, SavedRunState };

export interface TaskInfo {
  id: string;
  title: string;
  done: boolean;
  line: number;
  body: string;
  section?: string;
  files?: string[];
  after?: string[];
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
    /** Effective project language. */
    projectLanguage?: ProjectLanguage;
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
  review?: {
    verdict: 'approve' | 'changes_requested' | 'inconclusive';
    summary: string;
    findings: Array<{ severity: 'high' | 'medium' | 'low'; file?: string; line?: number; message: string }>;
  };
}

export interface ReviewInfo {
  id: string;
  branch: string;
  baseBranch: string;
  baseCommit: string;
  status: 'pending' | 'merged' | 'discarded';
  tasks: ReviewTaskInfo[];
}

/** The answer of every task-editing call: the new task list and any After: warnings. */
export interface TaskEditResult {
  task?: TaskInfo;
  tasks: TaskInfo[];
  warnings: string[];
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

export interface GitFileStatus {
  path: string;
  status: 'M' | 'A' | 'D' | 'R' | '??';
  /** Likely secret: never sent to Claude, unchecked by default. */
  excluded?: boolean;
}

export interface GitStatusInfo {
  branch: string | null;
  uncommitted: number;
  /** No git identity: commits would use Ralph GUI <ralph-gui@localhost>. */
  fallbackIdentity: boolean;
  files: GitFileStatus[];
}

export interface CommitPreview {
  message: string;
  files: string[];
  excluded: string[];
  diffStat: string;
  model: string | null;
  modelSource: 'picker' | 'settings' | 'default';
  costUsd: number;
  runId: string;
}

export interface Api {
  getWorkspace(): Promise<WorkspaceInfo>;
  initWorkspace(): Promise<WorkspaceInfo>;
  getChange(name: string): Promise<ChangeInfo>;
  updateTask(change: string, taskId: string, edit: { title?: string; body?: string }): Promise<TaskEditResult>;
  addTask(change: string, task: { title: string; body?: string; section?: string }): Promise<TaskEditResult>;
  deleteTask(change: string, taskId: string): Promise<TaskEditResult>;
  moveTask(change: string, taskId: string, direction: 'up' | 'down'): Promise<TaskEditResult>;
  saveFile(change: string, path: string, content: string): Promise<void>;
  startPlan(idea: string, model?: string): Promise<{ runId: string }>;
  startRun(change: string, taskIds: string[], mode: RunMode, model?: string, agents?: number, extraInstructions?: string): Promise<{ runId: string }>;
  /** The exact plan prompt Claude would get for this idea. */
  previewPlanPrompt(idea: string): Promise<{ prompt: string }>;
  /** The exact first-attempt implement prompt for the first selected open task (or a retried task with a note). */
  previewRunPrompt(change: string, taskIds: string[], options?: { extraInstructions?: string; reviewerNote?: string }): Promise<{ prompt: string; taskId: string }>;
  /** The archive's spec merge, computed without writing anything. */
  previewArchive(change: string): Promise<{ log: string[]; error?: string }>;
  startValidate(): Promise<{ runId: string }>;
  stopRun(runId: string): Promise<void>;
  getGitStatus(): Promise<GitStatusInfo>;
  /** Asks Claude for a commit message for the selected files; never commits. */
  previewCommitMessage(files: string[], model?: string): Promise<CommitPreview>;
  /** Commits exactly `files` with `message` (hooks run). */
  commitFiles(message: string, files: string[]): Promise<{ commit: string }>;
  /** Implement runs: pause after the current attempt, or at once with `now`. */
  pauseRun(runId: string, now?: boolean): Promise<void>;
  resumeRun(runId: string): Promise<{ runId: string }>;
  getRunState(runId: string): Promise<SavedRunState>;
  /** Deletes the saved state of a paused or interrupted run (its log is kept). */
  discardRun(runId: string): Promise<void>;
  /** Paused and interrupted runs of the current repo, newest first. */
  listResumable(): Promise<ResumableRun[]>;
  /**
   * Streams a run's events (from `options.from`, default 0); returns a function that closes the stream.
   * Closes itself after run_finished or run_paused. A dropped connection is retried once from the last
   * event seen; if that fails too, `onLost` is called.
   */
  subscribe(runId: string, onEvent: (event: RunEvent) => void, options?: { from?: number; onLost?: () => void }): () => void;
  getReview(id: string): Promise<ReviewInfo>;
  getTaskDiff(id: string, taskId: string): Promise<Truncatable & { text: string }>;
  acceptTask(id: string, taskId: string): Promise<ReviewInfo>;
  rejectTask(id: string, taskId: string): Promise<ReviewInfo>;
  retryTask(id: string, taskId: string, note: string, mode: RunMode, model?: string): Promise<{ runId: string }>;
  mergeReview(id: string): Promise<ReviewInfo>;
  discardReview(id: string): Promise<ReviewInfo>;
  getRecent(): Promise<RecentEntry[]>;
  openWorkspace(path: string): Promise<WorkspaceInfo>;
  getOverview(): Promise<Overview>;
  getHistory(query?: HistoryQuery): Promise<HistoryInfo>;
  getHistoryStats(query?: HistoryQuery): Promise<HistoryStatsInfo>;
  /** A download URL for the current filter (CSV or JSON). */
  exportHistoryUrl(format: 'csv' | 'json', query?: HistoryQuery): string;
  /** Deletes a run's log and state file. */
  deleteRun(id: string): Promise<void>;
  /** Removes leftover worktrees of runs that are not active, paused or interrupted. */
  pruneWorktrees(): Promise<{ removed: string[] }>;
  /** Deletes run logs older than retentionDays (paused and interrupted runs are kept). */
  pruneRuns(): Promise<{ deleted: string[]; retentionDays: number }>;
  getRunLog(id: string): Promise<Truncatable & { events: RunEvent[] }>;
  getConfig(): Promise<ConfigInfo>;
  saveConfig(values: ConfigValues): Promise<ConfigInfo>;
  listSpecs(): Promise<SpecSummary[]>;
  getSpec(domain: string): Promise<SpecDetails & { content: string }>;
  archiveChange(name: string, allowOpen: string[]): Promise<{ runId: string }>;
  gitInit(): Promise<WorkspaceInfo>;
  gitPreview(): Promise<InitialCommitPreview>;
  gitInitialCommit(body: { name?: string; email?: string; confirmSuspicious?: boolean }): Promise<{ commit: string }>;
  openIn(target: 'terminal' | 'editor' | 'folder'): Promise<void>;
  listTerminals(): Promise<TerminalInfo[]>;
  createTerminal(cols: number, rows: number): Promise<TerminalInfo>;
  terminalInput(id: string, data: string): Promise<void>;
  terminalResize(id: string, cols: number, rows: number): Promise<void>;
  closeTerminal(id: string): Promise<void>;
  /** Streams a terminal's output (replayed from `from`); returns a function that closes the stream. */
  openTerminalStream(id: string, onEvent: (event: TerminalStreamEvent) => void, onLost?: () => void): Promise<() => void>;
}

/** Big diffs and logs are cut by the server; `fullUrl` downloads them whole. */
export interface Truncatable {
  truncated?: boolean;
  fullUrl?: string;
}

export interface TerminalInfo {
  id: string;
  cwd: string;
}

export type TerminalStreamEvent = { type: 'data'; seq: number; data: string } | { type: 'exit'; code: number | null };

export interface InitialCommitPreview {
  files: string[];
  suspicious: string[];
  identity: { name: string; email: string } | null;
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

  // Terminal endpoints need the per-server-start session token (fetched once, same-origin only).
  let tokenPromise: Promise<string> | undefined;
  const sessionToken = (): Promise<string> => {
    tokenPromise ??= request<{ token: string }>('/api/session')
      .then((r) => r.token)
      .catch((err: unknown) => {
        tokenPromise = undefined;
        throw err;
      });
    return tokenPromise;
  };
  const terminalCall = async <T>(method: string, url: string, payload?: unknown): Promise<T> =>
    request<T>(url, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Ralph-Token': await sessionToken() },
      ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
    });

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
    updateTask: (change, taskId, edit) => send('PATCH', `/api/changes/${encodeURIComponent(change)}/tasks/${encodeURIComponent(taskId)}`, edit),
    addTask: (change, task) => send('POST', `/api/changes/${encodeURIComponent(change)}/tasks`, task),
    deleteTask: (change, taskId) => send('DELETE', `/api/changes/${encodeURIComponent(change)}/tasks/${encodeURIComponent(taskId)}`),
    moveTask: (change, taskId, direction) => send('POST', `/api/changes/${encodeURIComponent(change)}/tasks/${encodeURIComponent(taskId)}/move`, { direction }),
    saveFile: async (change, path, content) => {
      await send('PUT', `/api/changes/${encodeURIComponent(change)}/files`, { path, content });
    },
    startPlan: (idea, model) => send('POST', '/api/plan', { idea, model }),
    startRun: (change, taskIds, mode, model, agents, extraInstructions) =>
      send('POST', '/api/runs', { change, taskIds, mode, model, agents: agents && agents > 1 ? agents : undefined, extraInstructions: extraInstructions?.trim() ? extraInstructions : undefined }),
    previewPlanPrompt: (idea) => send('POST', '/api/plan/preview', { idea }),
    previewRunPrompt: (change, taskIds, options = {}) => send('POST', '/api/runs/preview', { change, taskIds, ...options }),
    previewArchive: (change) => send('POST', `/api/changes/${encodeURIComponent(change)}/archive/preview`, {}),
    startValidate: () => send('POST', '/api/validate'),
    getReview: (id) => request<ReviewInfo>(`/api/reviews/${encodeURIComponent(id)}`),
    getTaskDiff: (id, taskId) => request<Truncatable & { text: string }>(`/api/reviews/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/diff`),
    acceptTask: (id, taskId) => send('POST', `/api/reviews/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/accept`),
    rejectTask: (id, taskId) => send('POST', `/api/reviews/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/reject`),
    retryTask: (id, taskId, note, mode, model) =>
      send('POST', `/api/reviews/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/retry`, { note, mode, model }),
    mergeReview: (id) => send('POST', `/api/reviews/${encodeURIComponent(id)}/merge`),
    discardReview: (id) => send('POST', `/api/reviews/${encodeURIComponent(id)}/discard`),
    getRecent: () => request<RecentEntry[]>('/api/recent'),
    openWorkspace: (path) => send('POST', '/api/workspace/open', { path }),
    getOverview: () => request<Overview>('/api/overview'),
    getHistory: (query) => request<HistoryInfo>(`/api/history${historyQueryString(query)}`),
    getHistoryStats: (query) => request<HistoryStatsInfo>(`/api/history/stats${historyQueryString(query)}`),
    exportHistoryUrl: (format, query) => `/api/history/export${historyQueryString({ ...query, format } as HistoryQuery)}`,
    deleteRun: async (id) => {
      await send('DELETE', `/api/runs/${encodeURIComponent(id)}`);
    },
    pruneWorktrees: () => send('POST', '/api/worktrees/prune', {}),
    pruneRuns: () => send('POST', '/api/runs/prune', {}),
    getRunLog: (id) => request<Truncatable & { events: RunEvent[] }>(`/api/runs/${encodeURIComponent(id)}/log`),
    getConfig: () => request<ConfigInfo>('/api/config'),
    saveConfig: (values) => send('PUT', '/api/config', values),
    listSpecs: () => request<SpecSummary[]>('/api/specs'),
    getSpec: (domain) => request<SpecDetails & { content: string }>(`/api/specs/${encodeURIComponent(domain)}`),
    archiveChange: (name, allowOpen) => send('POST', `/api/changes/${encodeURIComponent(name)}/archive`, { allowOpen }),
    gitInit: () => send('POST', '/api/git/init'),
    gitPreview: () => request<InitialCommitPreview>('/api/git/initial-commit/preview'),
    gitInitialCommit: (body) => send('POST', '/api/git/initial-commit', body),
    openIn: async (target) => {
      await send('POST', '/api/open', { target });
    },
    listTerminals: () => terminalCall('GET', '/api/terminals'),
    createTerminal: (cols, rows) => terminalCall('POST', '/api/terminals', { cols, rows }),
    terminalInput: async (id, data) => {
      await terminalCall('POST', `/api/terminals/${encodeURIComponent(id)}/input`, { data });
    },
    terminalResize: async (id, cols, rows) => {
      await terminalCall('POST', `/api/terminals/${encodeURIComponent(id)}/resize`, { cols, rows });
    },
    closeTerminal: async (id) => {
      await terminalCall('DELETE', `/api/terminals/${encodeURIComponent(id)}`);
    },
    openTerminalStream: async (id, onEvent, onLost) => {
      if (!ES) throw new Error('EventSource is not available');
      const Source = ES;
      const token = await sessionToken();
      let next = 0;
      let retried = false;
      let closed = false;
      let source: EventSourceLike | undefined;
      const close = (): void => {
        if (!closed) {
          closed = true;
          source?.close();
        }
      };
      const open = (): void => {
        const s = new Source(`/api/terminals/${encodeURIComponent(id)}/stream?token=${encodeURIComponent(token)}${next > 0 ? `&from=${next}` : ''}`);
        source = s;
        s.onmessage = (msg) => {
          let event: TerminalStreamEvent;
          try {
            event = JSON.parse(msg.data) as TerminalStreamEvent;
          } catch {
            return;
          }
          if (event.type === 'data') {
            if (event.seq < next) return;
            next = event.seq + 1;
          }
          onEvent(event);
          if (event.type === 'exit') close();
        };
        s.onerror = () => {
          if (closed || source !== s) return;
          s.close();
          if (!retried) {
            retried = true;
            open();
          } else {
            closed = true;
            onLost?.();
          }
        };
      };
      open();
      return close;
    },
    stopRun: async (runId) => {
      await send('POST', `/api/runs/${encodeURIComponent(runId)}/stop`);
    },
    pauseRun: async (runId, now) => {
      await send('POST', `/api/runs/${encodeURIComponent(runId)}/pause`, now ? { now: true } : {});
    },
    resumeRun: (runId) => send('POST', `/api/runs/${encodeURIComponent(runId)}/resume`),
    getRunState: (runId) => request(`/api/runs/${encodeURIComponent(runId)}/state`),
    discardRun: async (runId) => {
      await send('POST', `/api/runs/${encodeURIComponent(runId)}/discard`);
    },
    listResumable: () => request('/api/runs/resumable'),
    getGitStatus: () => request('/api/git/status'),
    previewCommitMessage: (files, model) => send('POST', '/api/git/commit/preview', model ? { files, model } : { files }),
    commitFiles: (message, files) => send('POST', '/api/git/commit', { message, files }),
    subscribe(runId, onEvent, options = {}) {
      if (!ES) throw new Error('EventSource is not available');
      const Source = ES;
      let lastSeq = (options.from ?? 0) - 1;
      let retried = false;
      let closed = false;
      let source: EventSourceLike | undefined;
      const close = (): void => {
        if (closed) return;
        closed = true;
        source?.close();
      };
      const open = (from: number): void => {
        const s = new Source(`/api/runs/${encodeURIComponent(runId)}/events${from > 0 ? `?from=${from}` : ''}`);
        source = s;
        s.onmessage = (msg) => {
          let event: RunEvent;
          try {
            event = JSON.parse(msg.data) as RunEvent;
          } catch {
            return;
          }
          if (event.seq <= lastSeq) return; // already delivered before a reconnect
          lastSeq = event.seq;
          onEvent(event);
          // The server ends the stream after run_finished/run_paused; close so the browser does not reconnect.
          if (event.type === 'run_finished' || event.type === 'run_paused') close();
        };
        s.onerror = () => {
          if (closed || source !== s) return;
          s.close();
          if (!retried) {
            retried = true;
            open(lastSeq + 1);
          } else {
            closed = true;
            options.onLost?.();
          }
        };
      };
      open(options.from ?? 0);
      return close;
    },
  };
}
