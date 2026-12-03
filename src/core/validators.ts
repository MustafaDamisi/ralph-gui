import { spawn } from 'node:child_process';
import type { Validator } from './config.js';
import { killProcessTree } from './claude.js';

export interface ExecResult {
  exitCode: number | null;
  /** Combined stdout + stderr, in arrival order. */
  output: string;
}

export interface ExecOptions {
  cwd: string;
  signal?: AbortSignal;
}

/** Runs a shell command. Injected so tests never run real commands. */
export type ExecFn = (command: string, options: ExecOptions) => Promise<ExecResult>;

export interface ValidatorResult {
  id: string;
  command: string;
  passed: boolean;
  output: string;
  durationMs: number;
}

const OUTPUT_LIMIT = 200_000;
/** First line of validator output that was cut to its last OUTPUT_LIMIT characters. */
export const OUTPUT_TRUNCATED = '…(output truncated)';

export const defaultExec: ExecFn = (command, { cwd, signal }) =>
  new Promise<ExecResult>((resolve) => {
    if (signal?.aborted) {
      resolve({ exitCode: null, output: 'Aborted before start' });
      return;
    }
    const child = spawn(command, {
      cwd,
      shell: true,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', CI: process.env.CI ?? '1' },
    });
    let output = '';
    let cut = false;
    const append = (chunk: Buffer): void => {
      output += chunk.toString('utf8');
      if (output.length > OUTPUT_LIMIT * 2) {
        output = output.slice(output.length - OUTPUT_LIMIT);
        cut = true;
      }
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    const onAbort = (): void => killProcessTree(child.pid);
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      resolve({ exitCode: null, output: `${output}\n${err.message}` });
    });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      const tail = output.length > OUTPUT_LIMIT ? output.slice(output.length - OUTPUT_LIMIT) : output;
      resolve({ exitCode: code, output: cut || output.length > OUTPUT_LIMIT ? `${OUTPUT_TRUNCATED}
${tail}` : tail });
    });
  });

export interface RunValidatorsOptions {
  cwd: string;
  exec?: ExecFn;
  now?: () => number;
  signal?: AbortSignal;
  /** Stop after the first failing validator. */
  failFast?: boolean;
  /** Kill a validator (process tree) that runs longer than this and fail it with "Timed out after …ms". */
  timeoutMs?: number;
  onResult?: (result: ValidatorResult) => void;
}

/** How long to wait for a killed validator to report before giving up on it. */
export const TIMEOUT_GRACE_MS = 2000;

/**
 * Runs one command with its own abort signal: Stop (the run's signal) and the timeout both abort it,
 * which makes defaultExec kill the process tree. An exec that ignores the abort is given up on after
 * TIMEOUT_GRACE_MS.
 */
async function execWithTimeout(exec: ExecFn, command: string, cwd: string, signal: AbortSignal | undefined, timeoutMs: number | undefined): Promise<ExecResult> {
  const ctl = new AbortController();
  const forward = (): void => ctl.abort();
  signal?.addEventListener('abort', forward, { once: true });
  let timedOut = false;
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const giveUp = new Promise<ExecResult>((resolve) => {
    ctl.signal.addEventListener('abort', () => timers.push(setTimeout(() => resolve({ exitCode: null, output: '' }), TIMEOUT_GRACE_MS)), { once: true });
  });
  if (timeoutMs !== undefined && timeoutMs > 0) {
    timers.push(
      setTimeout(() => {
        timedOut = true;
        ctl.abort();
      }, timeoutMs),
    );
  }
  try {
    const run = exec(command, { cwd, signal: ctl.signal }).catch((err: unknown) => ({ exitCode: null, output: (err as Error).message }));
    const res = await Promise.race([run, giveUp]);
    if (!timedOut) return res;
    return { exitCode: null, output: `${res.output}${res.output && !res.output.endsWith('\n') ? '\n' : ''}Timed out after ${timeoutMs}ms` };
  } finally {
    for (const t of timers) clearTimeout(t);
    signal?.removeEventListener('abort', forward);
  }
}

/** Runs validators one after another (in order) and reports each result. */
export async function runValidators(validators: Validator[], options: RunValidatorsOptions): Promise<ValidatorResult[]> {
  const { cwd, exec = defaultExec, now = Date.now, signal, failFast = false, timeoutMs, onResult } = options;
  const results: ValidatorResult[] = [];
  for (const v of validators) {
    if (signal?.aborted) break;
    const started = now();
    const res = await execWithTimeout(exec, v.command, cwd, signal, timeoutMs);
    const result: ValidatorResult = {
      id: v.id,
      command: v.command,
      passed: res.exitCode === 0,
      output: res.output,
      durationMs: Math.max(0, now() - started),
    };
    results.push(result);
    onResult?.(result);
    if (failFast && !result.passed) break;
  }
  return results;
}
