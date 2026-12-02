import { describe, expect, it } from 'vitest';
import { defaultExec, runValidators, type ExecFn } from '../../src/core/validators.js';

describe('runValidators', () => {
  it('runs in order and captures pass/fail and output', async () => {
    const seen: string[] = [];
    const exec: ExecFn = async (command) => {
      seen.push(command);
      return command.includes('lint') ? { exitCode: 1, output: 'lint error' } : { exitCode: 0, output: 'ok' };
    };
    let t = 0;
    const results = await runValidators(
      [
        { id: 'test', command: 'npm run test' },
        { id: 'lint', command: 'npm run lint' },
        { id: 'build', command: 'npm run build' },
      ],
      { cwd: '.', exec, now: () => (t += 10) },
    );
    expect(seen).toEqual(['npm run test', 'npm run lint', 'npm run build']);
    expect(results.map((r) => [r.id, r.passed, r.output])).toEqual([
      ['test', true, 'ok'],
      ['lint', false, 'lint error'],
      ['build', true, 'ok'],
    ]);
    expect(results[0]!.durationMs).toBe(10);
  });

  it('treats a throwing exec as a failure', async () => {
    const results = await runValidators([{ id: 'x', command: 'x' }], {
      cwd: '.',
      exec: async () => {
        throw new Error('boom');
      },
    });
    expect(results[0]).toMatchObject({ passed: false, output: 'boom' });
  });

  it('stops early when aborted', async () => {
    const ctl = new AbortController();
    ctl.abort();
    const results = await runValidators([{ id: 'x', command: 'x' }], { cwd: '.', exec: async () => ({ exitCode: 0, output: '' }), signal: ctl.signal });
    expect(results).toEqual([]);
  });

  it('default exec runs a real shell command and captures output', async () => {
    const ok = await defaultExec('node -e "console.log(42)"', { cwd: process.cwd() });
    expect(ok.exitCode).toBe(0);
    expect(ok.output).toContain('42');
    const bad = await defaultExec('node -e "process.exit(3)"', { cwd: process.cwd() });
    expect(bad.exitCode).toBe(3);
  });
});
