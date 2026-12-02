import type { Pty, PtyFactory } from '../../src/core/terminal.js';

export interface FakePty extends Pty {
  emit(data: string): void;
  exit(code: number): void;
  written: string[];
  sizes: Array<[number, number]>;
  killed: boolean;
}

let nextPid = 4000;

/** A scriptable PTY; with `echo`, everything written is emitted back as output. */
export function createFakePty({ echo = false, pid }: { echo?: boolean; pid?: number } = {}): FakePty {
  const dataListeners: Array<(d: string) => void> = [];
  const exitListeners: Array<(e: { exitCode: number }) => void> = [];
  const pty: FakePty = {
    pid: pid ?? nextPid++,
    written: [],
    sizes: [],
    killed: false,
    onData: (fn) => dataListeners.push(fn),
    onExit: (fn) => exitListeners.push(fn),
    write(data) {
      pty.written.push(data);
      if (echo) pty.emit(data);
    },
    resize(cols, rows) {
      pty.sizes.push([cols, rows]);
    },
    kill() {
      pty.killed = true;
    },
    emit(data) {
      for (const fn of dataListeners) fn(data);
    },
    exit(code) {
      for (const fn of exitListeners) fn({ exitCode: code });
    },
  };
  return pty;
}

/** A factory that records each spawn and returns fake PTYs. */
export function fakePtyFactory(options: { echo?: boolean } = {}) {
  const spawned: Array<{ shell: string; args: string[]; cwd: string; cols: number; rows: number; pty: FakePty }> = [];
  const factory: PtyFactory = (shell, args, opts) => {
    const pty = createFakePty(options);
    spawned.push({ shell, args, cwd: opts.cwd, cols: opts.cols, rows: opts.rows, pty });
    return pty;
  };
  return { factory, spawned, loadPty: async () => factory };
}
