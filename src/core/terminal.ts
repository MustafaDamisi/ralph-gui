/**
 * Built-in terminal sessions: real PTYs (via an optional native module) with an ordered,
 * size-capped replay buffer so a reloaded page can reattach.
 */
import { randomBytes } from 'node:crypto';
import { killProcessTree } from './claude.js';

export interface Pty {
  pid: number;
  onData(listener: (data: string) => void): unknown;
  onExit(listener: (e: { exitCode: number }) => void): unknown;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

export type PtyFactory = (shell: string, args: string[], options: { cwd: string; cols: number; rows: number; env: NodeJS.ProcessEnv }) => Pty;
export type PtyLoader = () => Promise<PtyFactory>;

export const MAX_SESSIONS = 4;
export const REPLAY_BYTES = 256 * 1024;
export const INSTALL_HINT =
  'Terminal unavailable: the terminal module (@lydell/node-pty) could not be loaded. Run "npm install @lydell/node-pty" in the ralph-gui folder and restart Ralph GUI.';

export class TerminalUnavailableError extends Error {
  override name = 'TerminalUnavailableError';
}
export class TerminalLimitError extends Error {
  override name = 'TerminalLimitError';
}
export class TerminalNotFoundError extends Error {
  override name = 'TerminalNotFoundError';
}

interface NodePtyModule {
  spawn: (file: string, args: string[], options: Record<string, unknown>) => Pty;
}

/** Loads the optional native module lazily; a failure only disables the terminal. */
export const defaultPtyLoader: PtyLoader = async () => {
  const name = '@lydell/node-pty'; // a variable keeps bundlers and tsc from requiring it at build time
  const mod = (await import(name)) as Partial<NodePtyModule> & { default?: NodePtyModule };
  const spawn = mod.spawn ?? mod.default?.spawn;
  if (typeof spawn !== 'function') throw new Error('node-pty has no spawn()');
  return (shell, args, opts) => spawn(shell, args, { ...opts, name: 'xterm-256color' });
};

export type TerminalEvent = { type: 'data'; seq: number; data: string } | { type: 'exit'; code: number | null };

interface Session {
  id: string;
  cwd: string;
  pty: Pty;
  chunks: Array<{ seq: number; data: string; bytes: number }>;
  bytes: number;
  nextSeq: number;
  listeners: Set<(e: TerminalEvent) => void>;
}

const clamp = (n: unknown, min: number, max: number, fallback: number): number =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;

export function shellFor(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): { shell: string; args: string[] } {
  if (platform === 'win32') return { shell: 'powershell.exe', args: ['-NoLogo'] };
  return { shell: env.SHELL || '/bin/bash', args: [] };
}

export interface TerminalManagerOptions {
  loadPty?: PtyLoader;
  killTree?: (pid: number) => void;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

export class TerminalManager {
  private readonly sessions = new Map<string, Session>();
  private readonly loadPty: PtyLoader;
  private readonly killTree: (pid: number) => void;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;

  constructor(options: TerminalManagerOptions = {}) {
    this.loadPty = options.loadPty ?? defaultPtyLoader;
    this.killTree = options.killTree ?? ((pid) => killProcessTree(pid));
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
  }

  async create(root: string, cols: unknown, rows: unknown): Promise<{ id: string; cwd: string }> {
    if (this.sessions.size >= MAX_SESSIONS) throw new TerminalLimitError(`At most ${MAX_SESSIONS} terminals can be open; close one first.`);
    let factory: PtyFactory;
    try {
      factory = await this.loadPty();
    } catch {
      throw new TerminalUnavailableError(INSTALL_HINT);
    }
    const { shell, args } = shellFor(this.platform, this.env);
    const pty = factory(shell, args, { cwd: root, cols: clamp(cols, 20, 500, 100), rows: clamp(rows, 5, 200, 30), env: this.env });
    const session: Session = { id: randomBytes(4).toString('hex'), cwd: root, pty, chunks: [], bytes: 0, nextSeq: 0, listeners: new Set() };
    this.sessions.set(session.id, session);
    pty.onData((data) => this.push(session, data));
    pty.onExit(({ exitCode }) => this.finish(session, exitCode));
    return { id: session.id, cwd: root };
  }

  list(): Array<{ id: string; cwd: string; pid: number }> {
    // Read the pid live: on Windows (ConPTY) node-pty only knows it after the shell has started.
    return [...this.sessions.values()].map((s) => ({ id: s.id, cwd: s.cwd, pid: s.pty.pid }));
  }

  private get(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new TerminalNotFoundError(`Terminal not found: ${id}`);
    return s;
  }

  private push(session: Session, data: string): void {
    const chunk = { seq: session.nextSeq++, data, bytes: Buffer.byteLength(data) };
    session.chunks.push(chunk);
    session.bytes += chunk.bytes;
    // Keep at most REPLAY_BYTES: drop whole old chunks, else trim the front of the oldest one.
    // (Cutting inside a UTF-8 character can add a replacement char, so re-check until under the cap.)
    while (session.bytes > REPLAY_BYTES) {
      const first = session.chunks[0]!;
      const excess = session.bytes - REPLAY_BYTES;
      if (first.bytes <= excess && session.chunks.length > 1) {
        session.chunks.shift();
        session.bytes -= first.bytes;
        continue;
      }
      const kept = Buffer.from(first.data).subarray(Math.min(excess, first.bytes)).toString('utf8');
      const keptBytes = Buffer.byteLength(kept);
      session.bytes -= first.bytes - keptBytes;
      first.data = kept;
      first.bytes = keptBytes;
    }
    for (const fn of session.listeners) fn({ type: 'data', seq: chunk.seq, data });
  }

  private finish(session: Session, code: number | null): void {
    if (!this.sessions.has(session.id)) return;
    this.sessions.delete(session.id);
    for (const fn of session.listeners) fn({ type: 'exit', code });
    session.listeners.clear();
  }

  /** Replays buffered output with `seq >= from`, then delivers live events. */
  subscribe(id: string, from: number, fn: (e: TerminalEvent) => void): () => void {
    const session = this.get(id);
    for (const c of session.chunks) if (c.seq >= from) fn({ type: 'data', seq: c.seq, data: c.data });
    session.listeners.add(fn);
    return () => session.listeners.delete(fn);
  }

  write(id: string, data: string): void {
    this.get(id).pty.write(data);
  }

  resize(id: string, cols: unknown, rows: unknown): void {
    this.get(id).pty.resize(clamp(cols, 20, 500, 100), clamp(rows, 5, 200, 30));
  }

  /** Kills the whole process tree (node-pty's own kill can leave the shell running on Windows). */
  close(id: string): void {
    const session = this.get(id);
    try {
      const pid = session.pty.pid;
      if (pid > 0) this.killTree(pid);
    } finally {
      try {
        session.pty.kill();
      } catch {
        // already gone
      }
      this.finish(session, null);
    }
  }

  closeAll(): void {
    for (const id of [...this.sessions.keys()]) {
      try {
        this.close(id);
      } catch {
        // keep closing the others
      }
    }
  }
}
