import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { isValidChangeName, readChange, resolveInsideChange } from '../core/change.js';
import { loadConfig, type RalphConfig } from '../core/config.js';
import type { Run } from '../core/events.js';
import { createRunner, type RunnerDeps } from '../core/runner.js';
import { PlanRun, ValidateRun } from '../core/runs.js';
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
  const root = path.resolve(options.root);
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
      return c.json({ ...ws, activeRun: activeRun ? { id: activeRun.id, kind: activeRun.kind } : null });
    } catch (err) {
      return c.json({ error: (err as Error).message, root }, 400);
    }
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
