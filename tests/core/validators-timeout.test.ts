import { describe, expect, it } from 'vitest';
import { loadConfig, mergeConfig } from '../../src/core/config.js';
import { createRunner } from '../../src/core/runner.js';
import { defaultExec, runValidators, type ExecFn } from '../../src/core/validators.js';
import { fakeSpawnClaude, resultLine } from '../fakes/fake-claude.js';
import { tempDir, writeTree } from './helpers.js';

/** Never finishes on its own; resolves (like a killed process) once its signal aborts. */
const hanging: ExecFn = (_command, { signal }) =>
  new Promise((resolve) => {
    signal?.addEventListener('abort', () => resolve({ exitCode: null, output: 'partial output' }), { once: true });
  });

describe('Validator timeout', () => {
  it('Hanging validator times out', async () => {
    const root = await tempDir('ralph-timeout-');
    await writeTree(root, { 'openspec/changes/demo/tasks.md': '- [ ] 1.1 A\n', 'openspec/changes/demo/proposal.md': '# P' });
    const claude = fakeSpawnClaude({ lines: [resultLine(0.1)] });
    const run = createRunner({
      root,
      config: mergeConfig({ validators: [{ id: 'test', command: 'hang' }], validatorTimeoutMs: 200, isolation: 'none' }, []),
      change: 'demo',
      taskIds: ['1.1'],
      mode: 'single',
      deps: { spawnClaude: claude.spawnClaude, exec: hanging },
    });
    const started = Date.now();
    expect(await run.start()).toBe('failed');
    expect(Date.now() - started).toBeLessThan(2000);
    const result = run.events.find((e) => e.type === 'validator_result');
    expect(result).toMatchObject({ passed: false });
    expect(result && result.type === 'validator_result' ? result.output : '').toBe('partial output\nTimed out after 200ms');
  });

  it('gives up on an exec that ignores the abort', async () => {
    const deaf: ExecFn = () => new Promise(() => undefined);
    const [r] = await runValidators([{ id: 't', command: 'x' }], { cwd: '.', exec: deaf, timeoutMs: 50 });
    expect(r).toMatchObject({ passed: false, output: 'Timed out after 50ms' });
  }, 5000);

  it('kills a real hanging process', async () => {
    const [r] = await runValidators([{ id: 't', command: `node -e "setTimeout(() => {}, 1e6)"` }], { cwd: process.cwd(), exec: defaultExec, timeoutMs: 300 });
    expect(r!.passed).toBe(false);
    expect(r!.output).toContain('Timed out after 300ms');
    expect(r!.durationMs).toBeLessThan(5000);
  }, 15_000);

  it('a fast validator is unaffected; the setting is validated', async () => {
    const ok: ExecFn = async () => ({ exitCode: 0, output: 'fine' });
    const [r] = await runValidators([{ id: 't', command: 'x' }], { cwd: '.', exec: ok, timeoutMs: 1000 });
    expect(r).toMatchObject({ passed: true, output: 'fine' });
    expect((await loadConfig(await tempDir())).validatorTimeoutMs).toBe(600_000);
    const dir = await tempDir();
    await writeTree(dir, { '.ralph/config.json': '{"validatorTimeoutMs": -5}' });
    await expect(loadConfig(dir)).rejects.toThrow(/validatorTimeoutMs/);
  });
});
