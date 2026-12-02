import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { isValidChangeName, readChange, resolveInsideChange } from '../core/change.js';
import { ConfigError, configPath, configWarnings, DEFAULT_CONFIG, detectValidators, loadConfig, writeConfig, type RalphConfig } from '../core/config.js';
import { readHistory, readRunLog, RunNotFoundError } from '../core/history.js';
import { buildOverview } from '../core/overview.js';
import { listSpecs, readSpec, SpecNotFoundError } from '../core/spec-index.js';
import type { Run } from '../core/events.js';
import { GitConflictError, GitError } from '../core/git.js';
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
import { createRunner, type RunnerDeps } from '../core/runner.js';
import { ArchiveRun, PlanRun, ValidateRun } from '../core/runs.js';
import { initOpenSpec, listChanges, openWorkspace } from '../core/workspace.js';
import { streamRunEvents } from './sse.js';

export const DEFAULT_PORT = 4317;
const MAX_KEPT_RUNS = 20;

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
}

export interface AppState {
  readonly activeRun: Run | undefined;
  readonly runs: ReadonlyMap<string, Run>;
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

  const app = new Hono();

  // DNS-rebinding and cross-site protection: only our own host, and only same-origin writes.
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

  app.post('/api/plan', async (c) => {
    const body = await jsonBody(c);
    const idea = body?.idea;
    if (typeof idea !== 'string' || idea.trim() === '') return c.json({ error: 'idea must be a non-empty string' }, 400);
    if (activeRun) return busy(c);
    const config = await configOr400(c);
    if (config instanceof Response) return config;
    const run = new PlanRun({ root, config, idea, ...(options.deps ? { deps: options.deps } : {}) });
    launch(run);
    return c.json({ runId: run.id }, 202);
  });

  app.post('/api/runs', async (c) => {
    const body = await jsonBody(c);
    if (!body) return c.json({ error: 'Body must be JSON' }, 400);
    const { change, taskIds, mode } = body;
    if (mode !== 'single' && mode !== 'loop') return c.json({ error: 'mode must be "single" or "loop"' }, 400);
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
      await checkPreconditions(root, config, change, options.deps?.git);
    } catch (err) {
      if (err instanceof PreconditionError) return c.json({ error: err.message }, 400);
      throw err;
    }
    const run = createRunner({ root, config, change, taskIds: taskIds as string[], mode, ...(options.deps ? { deps: options.deps } : {}) });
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
      return c.json({ text: await taskDiff(reviewCtx(), session, c.req.param('taskId')) });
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

  app.get('/api/history', async (c) => c.json(await readHistory(root, { activeRunId: activeRun?.id, now: nowDate() })));

  app.get('/api/runs/:id/log', async (c) => {
    try {
      return c.json({ events: await readRunLog(root, c.req.param('id')) });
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
    const detectedValidators = await detectValidators(root);
    try {
      const effective = await loadConfig(root);
      return { values, effective, defaults: DEFAULT_CONFIG, detectedValidators, warnings: configWarnings(effective) };
    } catch (err) {
      return { values, effective: null, defaults: DEFAULT_CONFIG, detectedValidators, warnings: [], error: (err as Error).message };
    }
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
    get activeRun() {
      return activeRun;
    },
    get runs() {
      return runs;
    },
  };
  return Object.assign(app, { state });
}
