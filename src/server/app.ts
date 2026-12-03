import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkClaudeAvailable } from '../core/claude.js';
import { streamSSE } from 'hono/streaming';
import { contextPaths, isValidChangeName, readChange, resolveInsideChange, tasksPath } from '../core/change.js';
import { deleteTask, insertTask, moveTask, parseTasks, TaskEditError, updateTask, type Task } from '../core/tasks-file.js';
import { ConfigError, isValidModelId, configPath, configWarnings, DEFAULT_CONFIG, detectValidators, loadConfig, writeConfig, type RalphConfig } from '../core/config.js';
import {
  deleteRun,
  exportHistory,
  pruneRuns,
  historyCsv,
  historyStats,
  MAX_PAGE,
  queryHistory,
  readRunLog,
  RunNotFoundError,
  SORT_FIELDS,
  type HistoryFilters,
  type SortField,
} from '../core/history.js';
import { defaultAllowedTools, detectLanguage } from '../core/language.js';
import { buildOverview } from '../core/overview.js';
import { listSpecs, readSpec, SpecNotFoundError } from '../core/spec-index.js';
import type { Run, RunEvent } from '../core/events.js';
import { createGit, GitConflictError, GitError } from '../core/git.js';
import { checkPreconditions, PreconditionError } from '../core/isolation.js';
import {
  acceptTask,
  discardSession,
  loadSession,
  findPendingReview,
  loadSessions,
  mergeSession,
  prepareRetry,
  rejectTask,
  ReviewError,
  ReviewNotFoundError,
  sessionWithFiles,
  taskDiff,
} from '../core/review.js';
import { readRecent, recordRecent } from '../core/recent.js';
import { TerminalLimitError, TerminalManager, TerminalNotFoundError, TerminalUnavailableError, type TerminalEvent } from '../core/terminal.js';
import { GitSetupError, initRepository, makeInitialCommit, previewInitialCommit } from '../core/git-setup.js';
import { defaultLauncher, hasWindowsTerminal, LAUNCH_TARGETS, launchCommand, type LaunchTarget, type Launcher } from '../core/launch.js';
import { checkResume, createRunner, implementPromptFor, resumeRunner, type RunnerDeps } from '../core/runner.js';
import { deleteRunState, listResumable, listRunStates, markInterrupted, readRunState, RunStateError, type RunState } from '../core/run-state.js';
import { pruneWorktrees } from '../core/worktree.js';
import { ArchiveRun, CommitMessageRun, computeChangeMerge, PlanRun, planPromptFor, ValidateRun } from '../core/runs.js';
import { ArchiveError } from '../core/archive.js';
import { buildCommitDiff } from '../core/commit.js';
import { isSuspicious } from '../core/git-setup.js';
import { initOpenSpec, listChanges, openWorkspace } from '../core/workspace.js';
import { streamRunEvents } from './sse.js';

export const DEFAULT_PORT = 4317;
const MAX_KEPT_RUNS = 20;
const COMMIT_PREVIEW_TIMEOUT_MS = 60_000;
const MB = 1024 * 1024;
/** Diffs and run logs above this are cut in JSON answers; `?raw=1` downloads them whole. */
export const PAYLOAD_LIMIT_CHARS = 2 * MB;
/** Request body limits: change files may be larger than everything else. */
export const BODY_LIMIT_BYTES = 1 * MB;
export const FILE_BODY_LIMIT_BYTES = 5 * MB;

/** The package version, from package.json next to src/ (dev) or dist/ (built). */
export function packageVersion(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const rel of ['../../package.json', '../../../package.json']) {
    try {
      const pkg = JSON.parse(readFileSync(path.join(here, rel), 'utf8')) as { name?: string; version?: string };
      if (pkg.name === 'ralph-gui' && typeof pkg.version === 'string') return pkg.version;
    } catch {
      // try the next location
    }
  }
  return 'unknown';
}
const EXTRA_INSTRUCTIONS_MAX = 4000;
const RUN_KINDS = ['implement', 'plan', 'validate', 'archive', 'commit-message'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** History filters from query parameters, or the reason they are invalid (400). */
export function parseHistoryFilters(q: (name: string) => string | undefined): HistoryFilters | string {
  const f: HistoryFilters = {};
  for (const key of ['change', 'kind', 'status', 'model', 'q'] as const) {
    const v = q(key)?.trim();
    if (v) f[key] = v;
  }
  if (f.kind && !RUN_KINDS.includes(f.kind)) return `kind must be one of ${RUN_KINDS.join(', ')}`;
  for (const key of ['from', 'to'] as const) {
    const v = q(key)?.trim();
    if (!v) continue;
    if (!DATE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00`))) return `${key} must be a date like 2026-12-01`;
    f[key] = v;
  }
  const sort = q('sort')?.trim();
  if (sort) {
    const [field, dir = 'desc'] = sort.split(':');
    if (!(SORT_FIELDS as readonly string[]).includes(field ?? '') || (dir !== 'asc' && dir !== 'desc')) return `sort must be ${SORT_FIELDS.join('|')} with :asc or :desc`;
    f.sort = { field: field as SortField, dir };
  }
  for (const key of ['limit', 'offset'] as const) {
    const v = q(key)?.trim();
    if (!v) continue;
    const n = Number(v);
    if (!Number.isInteger(n) || n < (key === 'limit' ? 1 : 0)) return `${key} must be a ${key === 'limit' ? 'positive' : 'non-negative'} integer`;
    if (key === 'limit' && n > MAX_PAGE) return `limit must be at most ${MAX_PAGE}`;
    f[key] = n;
  }
  return f;
}

/** Resolves with the run's last event (run_finished), or rejects after `ms`. */
function waitForEnd(run: Run, ms: number): Promise<Extract<RunEvent, { type: 'run_finished' }>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error('timeout'));
    }, ms);
    // The replay may deliver run_finished synchronously; unsubscribe in a microtask, after `unsubscribe` exists.
    const unsubscribe = run.subscribe((e) => {
      if (e.type !== 'run_finished') return;
      clearTimeout(timer);
      queueMicrotask(() => unsubscribe());
      resolve(e);
    }, 0);
  });
}

export interface AppOptions {
  root: string;
  port?: number;
  deps?: Partial<RunnerDeps>;
  /** Built UI (`dist/web`) to serve at `/`. */
  staticDir?: string;
  /** Extra allowed `Origin` values, e.g. the Vite dev server. */
  extraOrigins?: string[];
  /** Record roots in the recent-repos list (default true). */
  recordRecent?: boolean;
  /** Starts the user's terminal/editor/file manager (injected in tests). */
  launcher?: Launcher;
  /** Built-in terminal sessions (injected in tests). */
  terminals?: TerminalManager;
  /** Whether the Claude CLI can run, for /api/health (injected in tests; the default runs `claude --version` once). */
  claudeCheck?: () => boolean;
}

export interface AppState {
  readonly activeRun: Run | undefined;
  readonly runs: ReadonlyMap<string, Run>;
  readonly terminals: TerminalManager;
  /** Per-start secret required by terminal endpoints. */
  readonly sessionToken: string;
  /** Settles when the startup clean-up (orphan worktrees) has finished. */
  readonly startup: Promise<void>;
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function jsonBody(c: Context): Promise<Record<string, unknown> | undefined> {
  try {
    const body: unknown = await c.req.json();
    return isRecord(body) ? body : undefined;
  } catch {
    return undefined;
  }
}

export function createApp(options: AppOptions): Hono & { state: AppState } {
  // The current workspace. Handlers read it per request; POST /api/workspace/open switches it.
  let root = path.resolve(options.root);
  if (options.recordRecent !== false) void recordRecent(root).catch(() => undefined);
  const port = options.port ?? DEFAULT_PORT;
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const allowedOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, ...(options.extraOrigins ?? [])]);

  const runs = new Map<string, Run>();
  let activeRun: Run | undefined;

  /** Runs left `running` by a crash or restart become `interrupted`; nothing is resumed automatically. */
  const detectInterrupted = (): void => {
    try {
      markInterrupted(root);
    } catch {
      // an unreadable runs folder must not stop the server
    }
  };
  detectInterrupted();

  /** Runs whose worktrees must survive a prune: the active one, and paused or interrupted ones. */
  const keepRunIds = (): string[] => [
    ...(activeRun ? [activeRun.id] : []),
    ...listRunStates(root)
      .filter((s) => s.status === 'paused' || s.status === 'interrupted')
      .map((s) => s.runId),
  ];
  // A server killed mid-run leaves worktrees behind; remove them once at start.
  const startup = pruneWorktrees(root, { keepRunIds: keepRunIds() }, options.deps?.git).then(
    () => undefined,
    () => undefined,
  );

  const app = new Hono();

  // DNS-rebinding and cross-site protection: only our own host, and only same-origin writes.
  // Body size limits, checked before any handler parses the body.
  app.use('/api/*', async (c, next) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD') return next();
    const limit = c.req.method === 'PUT' && /^\/api\/changes\/[^/]+\/files$/.test(c.req.path) ? FILE_BODY_LIMIT_BYTES : BODY_LIMIT_BYTES;
    return bodyLimit({ maxSize: limit, onError: (ctx) => ctx.json({ error: `Request body too large (limit ${limit / MB} MB)` }, 413) })(c, next);
  });

  app.use('*', async (c, next) => {
    const host = c.req.header('host') ?? new URL(c.req.url).host;
    if (!allowedHosts.has(host)) return c.json({ error: 'Forbidden host' }, 403);
    const origin = c.req.header('origin');
    if (origin !== undefined && c.req.method !== 'GET' && c.req.method !== 'HEAD' && !allowedOrigins.has(origin)) {
      return c.json({ error: 'Forbidden origin' }, 403);
    }
    await next();
  });

  async function configOr400(c: Context): Promise<RalphConfig | Response> {
    try {
      return await loadConfig(root);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  }

  function launch(run: Run): void {
    activeRun = run;
    runs.set(run.id, run);
    while (runs.size > MAX_KEPT_RUNS) {
      const oldest = runs.keys().next().value;
      if (oldest === undefined || runs.get(oldest) === activeRun) break;
      runs.delete(oldest);
    }
    void run
      .start()
      .catch(() => undefined)
      .finally(() => {
        if (activeRun === run) activeRun = undefined;
      });
  }

  const busy = (c: Context): Response =>
    c.json({ error: 'A run is already active', activeRunId: activeRun?.id }, 409);

  // --- health ------------------------------------------------------------

  let claudeOk: boolean | undefined;
  const claudeCheck =
    options.claudeCheck ??
    ((): boolean => {
      try {
        checkClaudeAvailable();
        return true;
      } catch {
        return false;
      }
    });
  app.get('/api/health', (c) => {
    claudeOk ??= claudeCheck();
    return c.json({ ok: true, version: packageVersion(), claude: claudeOk ? 'ok' : 'missing' });
  });

  // --- workspace ---------------------------------------------------------

  app.get('/api/workspace', async (c) => {
    try {
      const ws = await openWorkspace(root);
      const review = await reviewState(ws.config.isolation);
      return c.json({ ...ws, ...review, activeRun: activeRun ? { id: activeRun.id, kind: activeRun.kind } : null });
    } catch (err) {
      return c.json({ error: (err as Error).message, root }, 400);
    }
  });

  app.get('/api/recent', async (c) => c.json(await readRecent()));

  app.post('/api/workspace/open', async (c) => {
    const body = await jsonBody(c);
    if (typeof body?.path !== 'string' || body.path.trim() === '') return c.json({ error: 'path must be a non-empty string' }, 400);
    if (activeRun) return busy(c);
    const target = path.resolve(body.path.trim());
    let ws;
    try {
      ws = await openWorkspace(target);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
    root = ws.root;
    detectInterrupted();
    if (options.recordRecent !== false) await recordRecent(root).catch(() => undefined);
    const review = await reviewState(ws.config.isolation);
    return c.json({ ...ws, ...review, activeRun: null });
  });

  app.post('/api/workspace/init', async (c) => {
    await initOpenSpec(root);
    try {
      return c.json(await openWorkspace(root));
    } catch (err) {
      return c.json({ error: (err as Error).message, root }, 400);
    }
  });

  // --- changes -----------------------------------------------------------

  app.get('/api/changes/:name', async (c) => {
    const name = c.req.param('name');
    if (!isValidChangeName(name)) return c.json({ error: 'Invalid change name' }, 400);
    const change = await readChange(root, name);
    if (!change) return c.json({ error: `Change not found: ${name}` }, 404);
    return c.json(change);
  });

  app.put('/api/changes/:name/files', async (c) => {
    const name = c.req.param('name');
    if (!isValidChangeName(name)) return c.json({ error: 'Invalid change name' }, 400);
    const body = await jsonBody(c);
    if (!body || typeof body.path !== 'string' || typeof body.content !== 'string') {
      return c.json({ error: 'Body must be { path: string, content: string }' }, 400);
    }
    const target = resolveInsideChange(root, name, body.path);
    if (!target) return c.json({ error: 'Path must stay inside the change folder' }, 400);
    if (!(await listChanges(root)).includes(name)) return c.json({ error: `Change not found: ${name}` }, 404);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, body.content, 'utf8');
    return c.json({ ok: true, path: path.relative(path.join(root, 'openspec', 'changes', name), target).split(path.sep).join('/') });
  });

  // --- runs --------------------------------------------------------------

  // --- task editing ------------------------------------------------------

  /** `After:` problems worth telling the user about (never blocking). */
  function taskWarnings(tasks: Task[]): string[] {
    const ids = new Set(tasks.map((t) => t.id));
    const position = new Map(tasks.map((t, i) => [t.id, i] as const));
    const out: string[] = [];
    for (const t of tasks) {
      for (const dep of t.after ?? []) {
        if (!ids.has(dep)) out.push(`${t.id} has After: ${dep}, but there is no task ${dep}.`);
        else if (position.get(dep)! > position.get(t.id)!) out.push(`${t.id} comes before ${dep}, but its After: hint says it runs after ${dep}.`);
      }
    }
    return out;
  }

  /** Reads tasks.md, applies `edit`, writes it back. Refused while a run is active. */
  async function editTasks(c: Context, edit: (md: string) => { markdown: string; extra?: Record<string, unknown>; warnings?: string[] } | Response | Promise<{ markdown: string; extra?: Record<string, unknown>; warnings?: string[] } | Response>, status: 200 | 201 = 200): Promise<Response> {
    const name = c.req.param('name') ?? '';
    if (!isValidChangeName(name)) return c.json({ error: 'Invalid change name' }, 400);
    if (activeRun) return c.json({ error: 'A run is active; edit tasks when it has finished.', activeRunId: activeRun.id }, 409);
    const file = tasksPath(root, name);
    let markdown: string;
    try {
      markdown = await readFile(file, 'utf8');
    } catch {
      return c.json({ error: `Change not found: ${name}` }, 404);
    }
    let result;
    try {
      result = await edit(markdown);
    } catch (err) {
      if (err instanceof TaskEditError) return c.json({ error: err.message }, /^Unknown task id/.test(err.message) ? 404 : 400);
      throw err;
    }
    if (result instanceof Response) return result;
    await writeFile(file, result.markdown, 'utf8');
    const tasks = parseTasks(result.markdown);
    return c.json({ ...result.extra, tasks, warnings: [...(result.warnings ?? []), ...taskWarnings(tasks)] }, status);
  }

  const optionalString = (v: unknown): v is string | undefined => v === undefined || typeof v === 'string';

  app.patch('/api/changes/:name/tasks/:taskId', async (c) => {
    const body = await jsonBody(c);
    if (!body || !optionalString(body.title) || !optionalString(body.body) || (body.title === undefined && body.body === undefined)) {
      return c.json({ error: 'Send { title?, body? } with at least one of them' }, 400);
    }
    const id = c.req.param('taskId');
    return editTasks(c, (md) => {
      const markdown = updateTask(md, id, { ...(body.title !== undefined ? { title: body.title as string } : {}), ...(body.body !== undefined ? { body: body.body as string } : {}) });
      return { markdown, extra: { task: parseTasks(markdown).find((t) => t.id === id) } };
    });
  });

  app.post('/api/changes/:name/tasks', async (c) => {
    const body = await jsonBody(c);
    if (!body || typeof body.title !== 'string' || !optionalString(body.body) || !optionalString(body.section)) {
      return c.json({ error: 'Send { title, body?, section? }' }, 400);
    }
    return editTasks(
      c,
      (md) => {
        const { markdown, id } = insertTask(md, { title: body.title as string, ...(body.body ? { body: body.body as string } : {}), ...(body.section ? { section: body.section as string } : {}) });
        return { markdown, extra: { task: parseTasks(markdown).find((t) => t.id === id) } };
      },
      201,
    );
  });

  app.delete('/api/changes/:name/tasks/:taskId', async (c) => {
    const name = c.req.param('name');
    const id = c.req.param('taskId');
    return editTasks(c, async (md) => {
      const task = parseTasks(md).find((t) => t.id === id);
      if (!task) throw new TaskEditError(`Unknown task id: ${id}`);
      if (task.done) return c.json({ error: `Task ${id} is done; it cannot be deleted (its commit is part of the history).` }, 400);
      const inReview = (await loadSessions(root)).some((s) => s.status === 'pending' && s.tasks.some((t) => t.change === name && t.taskId === id));
      if (inReview) return c.json({ error: `Task ${id} is in a pending review; accept or reject it in the Review tab first.` }, 400);
      const dependents = parseTasks(md).filter((t) => t.after?.includes(id)).map((t) => t.id);
      const warnings = dependents.length > 0 ? [`${dependents.join(', ')} depend${dependents.length === 1 ? 's' : ''} on ${id} (After: hint); update or remove that hint.`] : [];
      return { markdown: deleteTask(md, id), warnings };
    });
  });

  app.post('/api/changes/:name/tasks/:taskId/move', async (c) => {
    const body = await jsonBody(c);
    if (body?.direction !== 'up' && body?.direction !== 'down') return c.json({ error: 'direction must be "up" or "down"' }, 400);
    const id = c.req.param('taskId');
    return editTasks(c, (md) => ({ markdown: moveTask(md, id, body.direction as 'up' | 'down') }));
  });

  // --- prompt previews ---------------------------------------------------

  app.post('/api/plan/preview', async (c) => {
    const body = await jsonBody(c);
    const idea = body?.idea;
    if (typeof idea !== 'string' || idea.trim() === '') return c.json({ error: 'idea must be a non-empty string' }, 400);
    return c.json({ prompt: await planPromptFor(root, idea) });
  });

  /** `extraInstructions` from a run request: undefined, a string, or the 400 message. */
  function extraOf(value: unknown): { extra?: string } | string {
    if (value === undefined || value === null || value === '') return {};
    if (typeof value !== 'string') return 'extraInstructions must be a string';
    if (value.length > EXTRA_INSTRUCTIONS_MAX) return `extraInstructions must be at most ${EXTRA_INSTRUCTIONS_MAX} characters`;
    return value.trim() === '' ? {} : { extra: value };
  }

  app.post('/api/runs/preview', async (c) => {
    const body = await jsonBody(c);
    if (!body) return c.json({ error: 'Body must be JSON' }, 400);
    const { change, taskIds } = body;
    if (typeof change !== 'string' || !isValidChangeName(change)) return c.json({ error: 'change is required' }, 400);
    if (!Array.isArray(taskIds) || taskIds.length === 0 || !taskIds.every((t) => typeof t === 'string')) return c.json({ error: 'taskIds must be a non-empty array of strings' }, 400);
    const extra = extraOf(body.extraInstructions);
    if (typeof extra === 'string') return c.json({ error: extra }, 400);
    const details = await readChange(root, change);
    if (!details) return c.json({ error: `Change not found: ${change}` }, 404);
    if (body.reviewerNote !== undefined && typeof body.reviewerNote !== 'string') return c.json({ error: 'reviewerNote must be a string' }, 400);
    const reviewerNote = typeof body.reviewerNote === 'string' && body.reviewerNote.trim() !== '' ? body.reviewerNote : undefined;
    // A retry from Review (with a note) re-opens a done task, so done tasks are allowed then.
    const task = details.tasks.find((t) => (!t.done || reviewerNote !== undefined) && (taskIds as string[]).includes(t.id));
    if (!task) return c.json({ error: 'None of the selected tasks is open' }, 400);
    const config = await configOr400(c);
    if (config instanceof Response) return config;
    const prompt = implementPromptFor({ config, change, task, specPaths: await contextPaths(root, change), ...(extra.extra ? { extraInstructions: extra.extra } : {}), ...(reviewerNote ? { reviewerNote } : {}) });
    return c.json({ prompt, taskId: task.id });
  });

  app.post('/api/changes/:name/archive/preview', async (c) => {
    const name = c.req.param('name');
    if (!isValidChangeName(name)) return c.json({ error: 'Invalid change name' }, 400);
    if (!(await listChanges(root)).includes(name)) return c.json({ error: `Change not found: ${name}` }, 404);
    const d = nowDate();
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    try {
      const merge = await computeChangeMerge(root, name, date);
      return c.json({ log: merge.log });
    } catch (err) {
      if (err instanceof ArchiveError) return c.json({ log: [], error: err.message });
      throw err;
    }
  });

  app.post('/api/plan', async (c) => {
    const body = await jsonBody(c);
    const idea = body?.idea;
    if (typeof idea !== 'string' || idea.trim() === '') return c.json({ error: 'idea must be a non-empty string' }, 400);
    const model = body?.model;
    if (model !== undefined && !isValidModelId(model)) return c.json({ error: 'Invalid model id' }, 400);
    if (activeRun) return busy(c);
    const config = await configOr400(c);
    if (config instanceof Response) return config;
    const run = new PlanRun({ root, config, idea, ...(model ? { model } : {}), ...(options.deps ? { deps: options.deps } : {}) });
    launch(run);
    return c.json({ runId: run.id }, 202);
  });

  app.post('/api/runs', async (c) => {
    const body = await jsonBody(c);
    if (!body) return c.json({ error: 'Body must be JSON' }, 400);
    const { change, taskIds, mode, model, agents } = body;
    if (mode !== 'single' && mode !== 'loop') return c.json({ error: 'mode must be "single" or "loop"' }, 400);
    const extra = extraOf(body.extraInstructions);
    if (typeof extra === 'string') return c.json({ error: extra }, 400);
    if (model !== undefined && !isValidModelId(model)) return c.json({ error: 'Invalid model id' }, 400);
    if (agents !== undefined && (typeof agents !== 'number' || !Number.isInteger(agents) || agents < 1 || agents > 4)) {
      return c.json({ error: 'agents must be an integer from 1 to 4' }, 400);
    }
    if (typeof change !== 'string' || !isValidChangeName(change)) return c.json({ error: 'change is required' }, 400);
    if (!Array.isArray(taskIds) || taskIds.length === 0 || !taskIds.every((t) => typeof t === 'string')) {
      return c.json({ error: 'taskIds must be a non-empty array of strings' }, 400);
    }
    if (activeRun) return busy(c);
    const details = await readChange(root, change);
    if (!details) return c.json({ error: `Change not found: ${change}` }, 404);
    const unknown = (taskIds as string[]).filter((id) => !details.tasks.some((t) => t.id === id));
    if (unknown.length > 0) return c.json({ error: `Unknown task ids: ${unknown.join(', ')}` }, 400);
    const config = await configOr400(c);
    if (config instanceof Response) return config;
    try {
      const plan = await checkPreconditions(root, config, change, options.deps?.git);
      if (typeof agents === 'number' && agents > 1 && plan.isolation !== 'branch') {
        return c.json({ error: 'Parallel agents need branch isolation: use a git repository with at least one commit and keep "isolation": "branch".' }, 400);
      }
    } catch (err) {
      if (err instanceof PreconditionError) return c.json({ error: err.message }, 400);
      throw err;
    }
    const run = createRunner({
      root,
      config,
      change,
      taskIds: taskIds as string[],
      mode,
      ...(model ? { model } : {}),
      ...(typeof agents === 'number' ? { agents } : {}),
      ...(extra.extra ? { extraInstructions: extra.extra } : {}),
      ...(options.deps ? { deps: options.deps } : {}),
    });
    launch(run);
    return c.json({ runId: run.id }, 202);
  });

  app.post('/api/validate', async (c) => {
    if (activeRun) return busy(c);
    const config = await configOr400(c);
    if (config instanceof Response) return config;
    const run = new ValidateRun({ root, config, ...(options.deps ? { deps: options.deps } : {}) });
    launch(run);
    return c.json({ runId: run.id }, 202);
  });

  // --- maintenance -------------------------------------------------------

  app.post('/api/worktrees/prune', async (c) => {
    if (activeRun) return busy(c);
    return c.json({ removed: await pruneWorktrees(root, { keepRunIds: keepRunIds() }, options.deps?.git) });
  });

  app.post('/api/runs/prune', async (c) => {
    let retentionDays = DEFAULT_CONFIG.retentionDays;
    try {
      retentionDays = (await loadConfig(root)).retentionDays;
    } catch {
      // an invalid config falls back to the default retention
    }
    const deleted = (await pruneRuns(root, retentionDays, nowDate().getTime())).filter((id) => id !== activeRun?.id);
    for (const id of deleted) runs.delete(id);
    return c.json({ deleted, retentionDays });
  });

  // --- pause and resume (registered before /api/runs/:id) ---------------
  app.get('/api/runs/resumable', (c) => c.json(listResumable(root)));

  /** The state file of a run, or the error response for it. */
  function stateOr(c: Context, id: string): RunState | Response {
    try {
      return readRunState(root, id);
    } catch (err) {
      if (err instanceof RunStateError) return c.json({ error: err.message }, err.code === 'not_found' ? 404 : 400);
      throw err;
    }
  }

  app.get('/api/runs/:id/state', (c) => {
    const state = stateOr(c, c.req.param('id'));
    return state instanceof Response ? state : c.json(state);
  });

  app.post('/api/runs/:id/pause', async (c) => {
    const run = runs.get(c.req.param('id'));
    if (!run) return c.json({ error: 'Run not found' }, 404);
    if (!run.pause) return c.json({ error: 'pause is only supported for implement runs' }, 400);
    if (run.status !== 'running') return c.json({ error: `The run is ${run.status}, not running` }, 409);
    const body = await jsonBody(c);
    run.pause(body?.now === true);
    return c.json({ id: run.id, status: 'pausing' });
  });

  app.post('/api/runs/:id/resume', async (c) => {
    const state = stateOr(c, c.req.param('id'));
    if (state instanceof Response) return state;
    if (activeRun) return busy(c);
    const config = await configOr400(c);
    if (config instanceof Response) return config;
    const reason = await checkResume(root, state, options.deps?.git);
    if (reason) return c.json({ error: reason }, 400);
    const run = resumeRunner(state, { root, config, ...(options.deps ? { deps: options.deps } : {}) });
    launch(run);
    return c.json({ runId: run.id }, 202);
  });

  app.post('/api/runs/:id/discard', (c) => {
    const state = stateOr(c, c.req.param('id'));
    if (state instanceof Response) return state;
    if (state.status !== 'paused' && state.status !== 'interrupted') {
      return c.json({ error: `Only paused or interrupted runs can be discarded (this one is ${state.status})` }, 400);
    }
    deleteRunState(root, state.runId);
    return c.json({ ok: true });
  });

  app.get('/api/runs/:id', (c) => {
    const run = runs.get(c.req.param('id'));
    if (!run) return c.json({ error: 'Run not found' }, 404);
    return c.json({ id: run.id, kind: run.kind, status: run.status });
  });

  app.post('/api/runs/:id/stop', (c) => {
    const run = runs.get(c.req.param('id'));
    if (!run) return c.json({ error: 'Run not found' }, 404);
    run.stop();
    return c.json({ ok: true });
  });

  app.get('/api/runs/:id/events', (c) => {
    const run = runs.get(c.req.param('id'));
    if (!run) return c.json({ error: 'Run not found' }, 404);
    return streamRunEvents(c, run);
  });


  // --- review -------------------------------------------------------------

  const reviewCtx = () => ({ root, ...(options.deps?.git ? { gitRunner: options.deps.git } : {}) });

  /** Effective isolation and the pending review (shared with the overview). */
  const reviewState = (configured: 'branch' | 'none') => findPendingReview(root, configured, options.deps?.git);

  function reviewFailure(c: Context, err: unknown): Response {
    if (err instanceof GitConflictError) return c.json({ error: err.message, conflict: true }, 409);
    if (err instanceof ReviewNotFoundError) return c.json({ error: err.message }, 404);
    if (err instanceof ReviewError || err instanceof PreconditionError || err instanceof GitError) {
      return c.json({ error: err.message }, 400);
    }
    throw err;
  }

  async function withSessionDetails(id: string): Promise<unknown> {
    return sessionWithFiles(reviewCtx(), await loadSession(root, id));
  }

  app.get('/api/reviews', async (c) => c.json(await loadSessions(root)));

  app.get('/api/reviews/:id', async (c) => {
    try {
      return c.json(await withSessionDetails(c.req.param('id')));
    } catch (err) {
      return reviewFailure(c, err);
    }
  });

  app.get('/api/reviews/:id/tasks/:taskId/diff', async (c) => {
    try {
      const session = await loadSession(root, c.req.param('id'));
      const text = await taskDiff(reviewCtx(), session, c.req.param('taskId'));
      if (c.req.query('raw') === '1') {
        return c.body(text, 200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${c.req.param('taskId')}.diff"` });
      }
      if (text.length <= PAYLOAD_LIMIT_CHARS) return c.json({ text });
      const fullUrl = `/api/reviews/${encodeURIComponent(c.req.param('id'))}/tasks/${encodeURIComponent(c.req.param('taskId'))}/diff?raw=1`;
      return c.json({ text: text.slice(0, PAYLOAD_LIMIT_CHARS), truncated: true, fullUrl });
    } catch (err) {
      return reviewFailure(c, err);
    }
  });

  const reviewAction =
    (action: (id: string, taskId: string) => Promise<unknown>) =>
    async (c: Context): Promise<Response> => {
      if (activeRun) return busy(c);
      try {
        const id = c.req.param('id') ?? '';
        await action(id, c.req.param('taskId') ?? '');
        return c.json(await withSessionDetails(id));
      } catch (err) {
        return reviewFailure(c, err);
      }
    };

  app.post('/api/reviews/:id/tasks/:taskId/accept', reviewAction((id, taskId) => acceptTask(reviewCtx(), id, taskId)));
  app.post('/api/reviews/:id/tasks/:taskId/reject', reviewAction((id, taskId) => rejectTask(reviewCtx(), id, taskId)));
  app.post('/api/reviews/:id/merge', reviewAction((id) => mergeSession(reviewCtx(), id)));
  app.post('/api/reviews/:id/discard', reviewAction((id) => discardSession(reviewCtx(), id)));

  app.post('/api/reviews/:id/tasks/:taskId/retry', async (c) => {
    if (activeRun) return busy(c);
    const body = await jsonBody(c);
    const note = body?.note;
    const model = body?.model;
    if (model !== undefined && !isValidModelId(model)) return c.json({ error: 'Invalid model id' }, 400);
    const mode = body?.mode;
    if (typeof note !== 'string' || note.trim() === '') return c.json({ error: 'note must be a non-empty string' }, 400);
    if (mode !== 'single' && mode !== 'loop') return c.json({ error: 'mode must be "single" or "loop"' }, 400);
    const config = await configOr400(c);
    if (config instanceof Response) return config;
    try {
      const plan = await prepareRetry(reviewCtx(), c.req.param('id'), c.req.param('taskId'), note, mode);
      const run = createRunner({
        root,
        config,
        change: plan.change,
        taskIds: plan.taskIds,
        mode: plan.mode,
        reviewerNote: plan.reviewerNote,
        ...(model ? { model } : {}),
        ...(options.deps ? { deps: options.deps } : {}),
      });
      launch(run);
      return c.json({ runId: run.id }, 202);
    } catch (err) {
      return reviewFailure(c, err);
    }
  });


  // --- developer hub -------------------------------------------------------

  const nowDate = (): Date => new Date(options.deps?.now ? options.deps.now() : Date.now());

  app.get('/api/overview', async (c) => c.json(await buildOverview(root, { activeRunId: activeRun?.id, ...(options.deps?.git ? { gitRunner: options.deps.git } : {}) })));

  app.get('/api/history', async (c) => {
    const filters = parseHistoryFilters((k) => c.req.query(k));
    if (typeof filters === 'string') return c.json({ error: filters }, 400);
    return c.json(await queryHistory(root, filters, { activeRunId: activeRun?.id, now: nowDate() }));
  });

  app.get('/api/history/stats', async (c) => {
    const filters = parseHistoryFilters((k) => c.req.query(k));
    if (typeof filters === 'string') return c.json({ error: filters }, 400);
    return c.json(await historyStats(root, filters, { activeRunId: activeRun?.id }));
  });

  app.get('/api/history/export', async (c) => {
    const format = c.req.query('format') ?? 'csv';
    if (format !== 'csv' && format !== 'json') return c.json({ error: 'format must be csv or json' }, 400);
    const filters = parseHistoryFilters((k) => c.req.query(k));
    if (typeof filters === 'string') return c.json({ error: filters }, 400);
    const runs = await exportHistory(root, filters, { activeRunId: activeRun?.id });
    const stamp = nowDate().toISOString().slice(0, 10);
    const body = format === 'csv' ? historyCsv(runs) : `${JSON.stringify(runs, null, 2)}\n`;
    return c.body(body, 200, {
      'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="ralph-history-${stamp}.${format}"`,
    });
  });

  app.delete('/api/runs/:id', async (c) => {
    const id = c.req.param('id');
    if (activeRun?.id === id) return c.json({ error: 'This run is still active; stop it first.' }, 409);
    try {
      await deleteRun(root, id);
    } catch (err) {
      if (err instanceof RunNotFoundError) return c.json({ error: err.message }, 404);
      throw err;
    }
    runs.delete(id);
    return c.json({ ok: true });
  });

  app.get('/api/runs/:id/log', async (c) => {
    const id = c.req.param('id');
    try {
      const events = await readRunLog(root, id);
      if (c.req.query('raw') === '1') {
        const text = await readFile(path.join(root, '.ralph', 'runs', `${id}.jsonl`), 'utf8');
        return c.body(text, 200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Content-Disposition': `attachment; filename="${id}.jsonl"` });
      }
      // Keep the events from the start until the payload reaches the limit.
      let size = 0;
      let kept = events.length;
      for (let i = 0; i < events.length; i++) {
        size += JSON.stringify(events[i]).length + 1;
        if (size > PAYLOAD_LIMIT_CHARS) {
          kept = i;
          break;
        }
      }
      if (kept === events.length) return c.json({ events });
      return c.json({ events: events.slice(0, kept), truncated: true, fullUrl: `/api/runs/${encodeURIComponent(id)}/log?raw=1` });
    } catch (err) {
      if (err instanceof RunNotFoundError) return c.json({ error: err.message }, 404);
      throw err;
    }
  });

  app.get('/api/specs', async (c) => c.json(await listSpecs(root)));

  app.get('/api/specs/:domain', async (c) => {
    try {
      return c.json(await readSpec(root, c.req.param('domain')));
    } catch (err) {
      if (err instanceof SpecNotFoundError) return c.json({ error: err.message }, 404);
      throw err;
    }
  });

  /** Everything the Settings screen needs. An invalid file is reported, not fatal, so it can be fixed. */
  async function configBody(): Promise<Record<string, unknown>> {
    let values: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(await readFile(configPath(root), 'utf8'));
      if (isRecord(parsed)) values = parsed;
    } catch {
      values = {};
    }
    const detectedLanguage = detectLanguage(root);
    let effective;
    try {
      effective = await loadConfig(root);
    } catch (err) {
      const detectedValidators = await detectValidators(root, detectedLanguage.language);
      const defaults = { ...DEFAULT_CONFIG, allowedTools: defaultAllowedTools(detectedLanguage.language), projectLanguage: detectedLanguage.language };
      return { values, effective: null, defaults, detectedValidators, detectedLanguage, warnings: [], error: (err as Error).message };
    }
    // Validators and default tools follow the effective language (the override when set).
    const detectedValidators = await detectValidators(root, effective.projectLanguage);
    const defaults = { ...DEFAULT_CONFIG, allowedTools: defaultAllowedTools(effective.projectLanguage), projectLanguage: effective.projectLanguage };
    return { values, effective, defaults, detectedValidators, detectedLanguage, warnings: configWarnings(effective) };
  }

  app.get('/api/config', async (c) => c.json(await configBody()));

  app.put('/api/config', async (c) => {
    if (activeRun) return busy(c);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Body must be a JSON object' }, 400);
    }
    try {
      await writeConfig(root, body);
    } catch (err) {
      if (err instanceof ConfigError) return c.json({ error: err.message }, 400);
      throw err;
    }
    return c.json(await configBody());
  });

  app.post('/api/changes/:name/archive', async (c) => {
    const name = c.req.param('name');
    if (!isValidChangeName(name)) return c.json({ error: 'Invalid change name' }, 400);
    const text = await c.req.text();
    let body: unknown = {};
    if (text.trim() !== '') {
      try {
        body = JSON.parse(text);
      } catch {
        return c.json({ error: 'Body must be JSON' }, 400);
      }
    }
    const allowOpen = isRecord(body) ? (body.allowOpen ?? []) : undefined;
    if (!Array.isArray(allowOpen) || !allowOpen.every((t) => typeof t === 'string')) {
      return c.json({ error: 'allowOpen must be an array of task ids' }, 400);
    }
    if (!(await listChanges(root)).includes(name)) return c.json({ error: `Change not found: ${name}` }, 404);
    if (activeRun) return busy(c);
    const config = await configOr400(c);
    if (config instanceof Response) return config;
    const run = new ArchiveRun({ root, config, change: name, allowOpen: allowOpen as string[], ...(options.deps ? { deps: options.deps } : {}) });
    launch(run);
    return c.json({ runId: run.id }, 202);
  });



  // --- built-in terminal ---------------------------------------------------

  const sessionToken = randomBytes(32).toString('hex');
  const terminals = options.terminals ?? new TerminalManager();
  const tokenBuffer = Buffer.from(sessionToken);

  // Same-origin pages can read this; other sites cannot (no CORS headers are ever sent).
  app.get('/api/session', (c) => c.json({ token: sessionToken }));

  const terminalGuard = async (c: Context, next: () => Promise<void>): Promise<Response | void> => {
    const given = c.req.header('x-ralph-token') ?? c.req.query('token') ?? '';
    const buf = Buffer.from(given);
    if (buf.length !== tokenBuffer.length || !timingSafeEqual(buf, tokenBuffer)) {
      return c.json({ error: 'Missing or invalid session token' }, 401);
    }
    try {
      if (!(await loadConfig(root)).terminal) {
        return c.json({ error: 'The built-in terminal is disabled for this repository ("terminal": false in .ralph/config.json).' }, 403);
      }
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
    await next();
  };
  app.use('/api/terminals', terminalGuard);
  app.use('/api/terminals/*', terminalGuard);

  const terminalFailure = (c: Context, err: unknown): Response => {
    if (err instanceof TerminalNotFoundError) return c.json({ error: err.message }, 404);
    if (err instanceof TerminalUnavailableError) return c.json({ error: err.message }, 503);
    if (err instanceof TerminalLimitError) return c.json({ error: err.message }, 409);
    throw err;
  };

  app.get('/api/terminals', (c) => c.json(terminals.list()));

  app.post('/api/terminals', async (c) => {
    const body = (await jsonBody(c)) ?? {};
    try {
      return c.json(await terminals.create(root, body.cols, body.rows), 201);
    } catch (err) {
      return terminalFailure(c, err);
    }
  });

  app.get('/api/terminals/:id/stream', (c) => {
    const id = c.req.param('id');
    if (!terminals.list().some((t) => t.id === id)) return c.json({ error: `Terminal not found: ${id}` }, 404);
    const fromHeader = Number.parseInt(c.req.header('last-event-id') ?? '', 10);
    const fromQuery = Number.parseInt(c.req.query('from') ?? '', 10);
    const from = Number.isFinite(fromHeader) ? fromHeader + 1 : Number.isFinite(fromQuery) ? fromQuery : 0;
    return streamSSE(c, async (stream) => {
      const queue: TerminalEvent[] = [];
      let wake: (() => void) | undefined;
      let done = false;
      let unsubscribe: () => void;
      try {
        unsubscribe = terminals.subscribe(id, from, (e) => {
          queue.push(e);
          wake?.();
        });
      } catch {
        return;
      }
      stream.onAbort(() => {
        done = true;
        wake?.();
      });
      try {
        while (!done) {
          while (queue.length > 0 && !done) {
            const e = queue.shift()!;
            if (e.type === 'data') {
              await stream.writeSSE({ id: String(e.seq), data: JSON.stringify(e) });
            } else {
              await stream.writeSSE({ data: JSON.stringify(e) });
              done = true;
            }
          }
          if (done) break;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
        }
      } finally {
        unsubscribe();
      }
    });
  });

  app.post('/api/terminals/:id/input', async (c) => {
    const body = await jsonBody(c);
    if (typeof body?.data !== 'string') return c.json({ error: 'data must be a string' }, 400);
    try {
      terminals.write(c.req.param('id'), body.data);
      return c.json({ ok: true });
    } catch (err) {
      return terminalFailure(c, err);
    }
  });

  app.post('/api/terminals/:id/resize', async (c) => {
    const body = (await jsonBody(c)) ?? {};
    try {
      terminals.resize(c.req.param('id'), body.cols, body.rows);
      return c.json({ ok: true });
    } catch (err) {
      return terminalFailure(c, err);
    }
  });

  app.delete('/api/terminals/:id', (c) => {
    try {
      terminals.close(c.req.param('id'));
      return c.json({ ok: true });
    } catch (err) {
      return terminalFailure(c, err);
    }
  });

  // --- quick actions ------------------------------------------------------

  const launcher = options.launcher ?? defaultLauncher;

  async function workspaceBody(): Promise<Record<string, unknown>> {
    const ws = await openWorkspace(root);
    return { ...ws, ...(await reviewState(ws.config.isolation)), activeRun: activeRun ? { id: activeRun.id, kind: activeRun.kind } : null };
  }

  const setupFailure = (c: Context, err: unknown): Response => {
    if (err instanceof GitSetupError || err instanceof GitError) return c.json({ error: err.message }, 400);
    throw err;
  };

  app.post('/api/git/init', async (c) => {
    if (activeRun) return busy(c);
    try {
      await initRepository(root, options.deps?.git);
      return c.json(await workspaceBody());
    } catch (err) {
      return setupFailure(c, err);
    }
  });

  app.get('/api/git/initial-commit/preview', async (c) => {
    try {
      return c.json(await previewInitialCommit(root, options.deps?.git));
    } catch (err) {
      return setupFailure(c, err);
    }
  });

  app.post('/api/git/initial-commit', async (c) => {
    if (activeRun) return busy(c);
    const body = (await jsonBody(c)) ?? {};
    const name = typeof body.name === 'string' ? body.name : undefined;
    const email = typeof body.email === 'string' ? body.email : undefined;
    try {
      const commit = await makeInitialCommit(
        root,
        { ...(name !== undefined ? { name } : {}), ...(email !== undefined ? { email } : {}), confirmSuspicious: body.confirmSuspicious === true },
        options.deps?.git,
      );
      return c.json({ commit });
    } catch (err) {
      return setupFailure(c, err);
    }
  });

  // --- Commit with AI ------------------------------------------------------

  /** Why the working tree cannot be committed from the UI right now, or undefined. */
  async function commitRefusal(): Promise<string | undefined> {
    const git = createGit(root, options.deps?.git);
    if (!(await git.isRepo())) return 'This folder is not a git repository.';
    if (!(await git.hasCommits())) return 'This repository has no commits yet: use Initialize git on Overview for the first commit.';
    const branch = await git.currentBranch();
    if (branch === undefined) return 'HEAD is detached. Check out a branch first.';
    if (branch.startsWith('ralph/')) return `You are on the review branch ${branch}: finish or merge the review first.`;
    return undefined;
  }

  app.get('/api/git/status', async (c) => {
    const git = createGit(root, options.deps?.git);
    if (!(await git.isRepo())) return c.json({ error: 'This folder is not a git repository.' }, 400);
    const files = await git.dirtyFiles();
    return c.json({
      branch: (await git.currentBranch()) ?? null,
      uncommitted: files.length,
      fallbackIdentity: await git.needsFallbackIdentity(),
      files: files.map((f) => ({ ...f, ...(isSuspicious(f.path) ? { excluded: true } : {}) })),
    });
  });

  /** The selected files, checked against what is dirty now. */
  async function selection(c: Context, raw: unknown, all: boolean): Promise<{ files: string[]; dirty: Awaited<ReturnType<ReturnType<typeof createGit>['dirtyFiles']>> } | Response> {
    const dirty = await createGit(root, options.deps?.git).dirtyFiles();
    if (raw === undefined && all) return { files: dirty.map((d) => d.path), dirty };
    if (!Array.isArray(raw) || !raw.every((f) => typeof f === 'string')) return c.json({ error: 'files must be an array of paths' }, 400);
    if (raw.length === 0) return c.json({ error: 'Select at least one file.' }, 400);
    const known = new Set(dirty.map((d) => d.path));
    const stale = (raw as string[]).filter((f) => !known.has(f));
    if (stale.length > 0) return c.json({ error: `These files no longer have uncommitted changes: ${stale.join(', ')}` }, 400);
    return { files: raw as string[], dirty };
  }

  app.post('/api/git/commit/preview', async (c) => {
    const body = (await jsonBody(c)) ?? {};
    if (body.model !== undefined && !isValidModelId(body.model)) return c.json({ error: 'Invalid model id' }, 400);
    if (activeRun) return busy(c);
    const refusal = await commitRefusal();
    if (refusal) return c.json({ error: refusal }, 400);
    const sel = await selection(c, body.files, true);
    if (sel instanceof Response) return sel;
    if (sel.files.length === 0) return c.json({ error: 'There is nothing to commit.' }, 400);
    const config = await configOr400(c);
    if (config instanceof Response) return config;
    const diff = await buildCommitDiff(root, sel.files, sel.dirty, options.deps?.git);
    if (diff.excluded.length === sel.files.length) {
      return c.json({ error: 'Only files that may contain secrets are selected; they are never sent to Claude. Write the message yourself.', excluded: diff.excluded }, 400);
    }
    const run = new CommitMessageRun({ root, config, diff: diff.text, ...(typeof body.model === 'string' ? { model: body.model } : {}), ...(options.deps ? { deps: options.deps } : {}) });
    launch(run);
    let end;
    try {
      end = await waitForEnd(run, COMMIT_PREVIEW_TIMEOUT_MS);
    } catch {
      run.stop();
      return c.json({ error: 'Claude did not answer within 60 seconds.', runId: run.id }, 504);
    }
    if (end.status !== 'completed' || run.message === undefined) {
      return c.json({ error: end.error ?? `The commit message run ${end.status}.`, runId: run.id }, 502);
    }
    return c.json({
      message: run.message,
      files: sel.files,
      excluded: diff.excluded,
      diffStat: diff.stat,
      model: run.model ?? null,
      modelSource: run.modelSource,
      costUsd: run.costUsd,
      runId: run.id,
    });
  });

  app.post('/api/git/commit', async (c) => {
    const body = await jsonBody(c);
    if (!body) return c.json({ error: 'Body must be JSON' }, 400);
    if (typeof body.message !== 'string' || body.message.trim() === '') return c.json({ error: 'The commit message is empty.' }, 400);
    if (activeRun) return busy(c);
    const refusal = await commitRefusal();
    if (refusal) return c.json({ error: refusal }, 400);
    const sel = await selection(c, body.files, false);
    if (sel instanceof Response) return sel;
    try {
      const commit = await createGit(root, options.deps?.git).commitSelected(body.message, sel.files);
      return c.json({ commit });
    } catch (err) {
      if (err instanceof GitError) return c.json({ error: err.message }, 400);
      throw err;
    }
  });

  app.post('/api/open', async (c) => {
    const body = await jsonBody(c);
    const target = body?.target;
    if (typeof target !== 'string' || !(LAUNCH_TARGETS as readonly string[]).includes(target)) {
      return c.json({ error: 'target must be "terminal", "editor" or "folder"' }, 400);
    }
    const config = await configOr400(c);
    if (config instanceof Response) return config;
    try {
      const cmd = launchCommand(target as LaunchTarget, { platform: process.platform, editor: config.editor, hasWindowsTerminal: hasWindowsTerminal() });
      await launcher(cmd, root);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 500);
    }
  });

  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

  // --- static UI ----------------------------------------------------------

  if (options.staticDir) {
    const staticDir = path.resolve(options.staticDir);
    app.get('*', async (c) => {
      const urlPath = decodeURIComponent(new URL(c.req.url).pathname);
      let file = path.resolve(staticDir, `.${urlPath}`);
      if (file !== staticDir && !file.startsWith(staticDir + path.sep)) return c.notFound();
      try {
        if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html');
      } catch {
        file = path.join(staticDir, 'index.html');
      }
      try {
        const data = await readFile(file);
        const type = CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
        return c.body(data, 200, { 'Content-Type': type });
      } catch {
        return c.text('UI not built. Run "npm run build" first.', 404);
      }
    });
  }

  const state: AppState = {
    startup,
    get activeRun() {
      return activeRun;
    },
    get runs() {
      return runs;
    },
    terminals,
    sessionToken,
  };
  return Object.assign(app, { state });
}
