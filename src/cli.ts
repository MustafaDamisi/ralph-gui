import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { checkClaudeAvailable } from './core/claude.js';
import { openWorkspace } from './core/workspace.js';
import { createApp, DEFAULT_PORT } from './server/app.js';

export interface CliOptions {
  root: string;
  port: number;
  open: boolean;
}

export const USAGE = `Usage: ralph-gui [repoPath] [--port <n>] [--no-open]

  repoPath     Repository to work on (default: current directory)
  --port <n>   Port to listen on, on 127.0.0.1 (default: ${DEFAULT_PORT})
  --no-open    Do not open the browser
`;

export class CliError extends Error {
  override name = 'CliError';
}

export function parseCliArgs(argv: string[], cwd: string = process.cwd()): CliOptions {
  let repo: string | undefined;
  let port = DEFAULT_PORT;
  let open = true;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--no-open') {
      open = false;
    } else if (arg === '--port' || arg.startsWith('--port=')) {
      const value = arg === '--port' ? argv[++i] : arg.slice('--port='.length);
      const n = Number(value);
      if (value === undefined || !Number.isInteger(n) || n < 1 || n > 65535) throw new CliError(`Invalid --port: ${value ?? '(missing)'}`);
      port = n;
    } else if (arg === '--help' || arg === '-h') {
      throw new CliError(USAGE);
    } else if (arg.startsWith('-')) {
      throw new CliError(`Unknown option: ${arg}\n\n${USAGE}`);
    } else if (repo === undefined) {
      repo = arg;
    } else {
      throw new CliError(`Unexpected argument: ${arg}\n\n${USAGE}`);
    }
  }
  return { root: path.resolve(cwd, repo ?? '.'), port, open };
}

/** The command that opens a URL in the default browser on each platform. */
export function browserCommand(url: string, platform: NodeJS.Platform = process.platform): { command: string; args: string[] } {
  if (platform === 'win32') return { command: 'cmd', args: ['/c', 'start', '""', url] };
  if (platform === 'darwin') return { command: 'open', args: [url] };
  return { command: 'xdg-open', args: [url] };
}

function openBrowser(url: string): void {
  const { command, args } = browserCommand(url);
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // Opening the browser is a convenience; the URL is printed anyway.
  }
}

/** `dist/web` next to the compiled `dist/src/cli.js`. */
function defaultStaticDir(): string | undefined {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const candidate of [path.resolve(here, '..', 'web'), path.resolve(here, '..', 'dist', 'web')]) {
    if (existsSync(path.join(candidate, 'index.html'))) return candidate;
  }
  return undefined;
}

export async function main(argv: string[]): Promise<void> {
  let options: CliOptions;
  try {
    options = parseCliArgs(argv);
  } catch (err) {
    console.error((err as Error).message);
    process.exitCode = err instanceof CliError && (err as Error).message === USAGE ? 0 : 1;
    return;
  }

  try {
    await openWorkspace(options.root);
  } catch (err) {
    console.error(`ralph-gui: ${(err as Error).message}`);
    process.exitCode = 1;
    return;
  }

  try {
    const version = checkClaudeAvailable();
    console.log(`Using Claude Code ${version}`);
  } catch (err) {
    console.error(`ralph-gui: ${(err as Error).message}`);
    process.exitCode = 1;
    return;
  }

  const staticDir = defaultStaticDir();
  const devOrigin = process.env.RALPH_DEV_ORIGIN;
  const app = createApp({
    root: options.root,
    port: options.port,
    ...(staticDir ? { staticDir } : {}),
    ...(devOrigin ? { extraOrigins: devOrigin.split(',') } : {}),
  });

  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: options.port }, (info) => {
    const url = `http://127.0.0.1:${info.port}`;
    console.log(`Ralph GUI for ${options.root}`);
    console.log(`Listening on ${url}`);
    if (!staticDir) console.log('(UI not built: run "npm run build", or use "npm run dev" for the Vite dev server)');
    if (options.open) openBrowser(url);
  });
  server.on('error', (err: NodeJS.ErrnoException) => {
    console.error(
      err.code === 'EADDRINUSE' ? `ralph-gui: port ${options.port} is in use; pick another with --port` : `ralph-gui: ${err.message}`,
    );
    process.exit(1);
  });

  // Shells must never outlive Ralph GUI.
  process.on('exit', () => app.state.terminals.closeAll());
  const shutdown = (): void => {
    app.state.terminals.closeAll();
    app.state.activeRun?.stop();
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
