import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ClaudeChild, ClaudeHandle, SpawnFn } from '../../src/core/claude.js';
import { startClaude } from '../../src/core/claude.js';
import type { SpawnClaudeFn } from '../../src/core/runner.js';

export interface FakeChild extends ClaudeChild {
  stdout: PassThrough;
  stderr: PassThrough;
  /** Ends the process with an exit code (closes the streams first, like a real process). */
  exit(code?: number): void;
}

let nextPid = 1000;

/** An EventEmitter-based stand-in for a ChildProcess with scripted stdout. */
export function createFakeChild(): FakeChild {
  const emitter = new EventEmitter();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let exited = false;
  const child = Object.assign(emitter, {
    pid: nextPid++,
    stdout,
    stderr,
    stdin: null,
    exit(code = 0) {
      if (exited) return;
      exited = true;
      stdout.end();
      stderr.end();
      setImmediate(() => emitter.emit('close', code));
    },
  });
  return child as unknown as FakeChild;
}

export interface Script {
  /** stdout lines to print (objects are JSON-encoded). */
  lines?: Array<string | Record<string, unknown>>;
  exitCode?: number;
  /** When true the process never exits on its own. */
  hang?: boolean;
  /** Called after spawn, before output; lets a fake edit files the way Claude would. */
  onSpawn?: (args: string[], cwd: string) => void | Promise<void>;
}

export function resultLine(cost: number, isError = false): Record<string, unknown> {
  return { type: 'result', subtype: 'success', total_cost_usd: cost, is_error: isError, result: 'done' };
}

export function assistantLine(text: string): Record<string, unknown> {
  return { type: 'assistant', message: { content: [{ type: 'text', text }] } };
}

export interface SpawnCall {
  args: string[];
  cwd: string;
  child: FakeChild;
}

/** A spawn function that plays a script; pass one script, or a function of the call index. */
export function fakeSpawn(scripts: Script | ((call: number, args: string[]) => Script)): { spawn: SpawnFn; calls: SpawnCall[] } {
  const calls: SpawnCall[] = [];
  const spawn: SpawnFn = (args, { cwd }) => {
    const script = typeof scripts === 'function' ? scripts(calls.length, args) : scripts;
    const child = createFakeChild();
    calls.push({ args, cwd, child });
    void (async () => {
      await script.onSpawn?.(args, cwd);
      for (const line of script.lines ?? []) {
        child.stdout.write(`${typeof line === 'string' ? line : JSON.stringify(line)}\n`);
      }
      if (!script.hang) child.exit(script.exitCode ?? 0);
    })();
    return child;
  };
  return { spawn, calls };
}

/** Same, shaped as the runner's `spawnClaude` dependency. */
export function fakeSpawnClaude(scripts: Script | ((call: number, args: string[]) => Script)): { spawnClaude: SpawnClaudeFn; calls: SpawnCall[] } {
  const { spawn, calls } = fakeSpawn(scripts);
  const spawnClaude: SpawnClaudeFn = (args, { cwd, onEvent }): ClaudeHandle => startClaude({ args, cwd, spawn, onEvent });
  return { spawnClaude, calls };
}
