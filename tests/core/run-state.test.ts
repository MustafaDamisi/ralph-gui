import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { mergeConfig } from '../../src/core/config.js';
import { runLogPath } from '../../src/core/events.js';
import {
  listResumable,
  markInterrupted,
  readRunState,
  RunStateError,
  runStatePath,
  tasksHash,
  writeRunState,
  type RunState,
} from '../../src/core/run-state.js';
import { createRunner } from '../../src/core/runner.js';
import type { ExecFn } from '../../src/core/validators.js';
import { fakeSpawnClaude, resultLine } from '../fakes/fake-claude.js';
import { git, gitAvailable, initRepo, isolateGitConfig } from './git-helpers.js';
import { tempDir, writeTree } from './helpers.js';

function sampleState(overrides: Partial<RunState> = {}): RunState {
  return {
    runId: 'r1',
    kind: 'implement',
    status: 'paused',
    change: 'demo',
    taskIds: ['1.1', '1.2'],
    mode: 'loop',
    agents: 1,
    configSnapshot: {
      runBudgetUsd: 5,
      maxAttemptsPerTask: 3,
      maxConflictRetries: 3,
      failFastValidators: true,
      validators: [{ id: 'test', command: 't' }],
      reviewer: 'off',
      allowedTools: ['Read'],
    },
    totalCostUsd: 1.2,
    taskStatus: { '1.1': 'done' },
    attempts: { '1.1': 1, '1.2': 2 },
    conflicts: {},
    tasksHash: 'abc',
    createdAt: '2026-12-03T10:00:00.000Z',
    updatedAt: '2026-12-03T10:05:00.000Z',
    ...overrides,
  };
}

describe('Run state file', () => {
  it('round trips and writes atomically', async () => {
    const root = await tempDir('ralph-state-');
    const state = sampleState({ lastFailure: { '1.2': [{ id: 'test', output: 'boom' }] } });
    writeRunState(root, state);
    expect(readRunState(root, 'r1')).toEqual(state);
    expect(readdirSync(path.dirname(runStatePath(root, 'r1'))).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('Corrupt state rejected', async () => {
    const root = await tempDir('ralph-state-');
    await writeTree(root, { '.ralph/runs/bad.state.json': '{oops', '.ralph/runs/partial.state.json': '{"runId":"partial"}' });
    expect(() => readRunState(root, 'bad')).toThrow(/corrupt state/);
    expect(() => readRunState(root, 'partial')).toThrow(/corrupt state/);
    try {
      readRunState(root, 'bad');
    } catch (err) {
      expect(err).toBeInstanceOf(RunStateError);
      expect((err as RunStateError).code).toBe('corrupt');
    }
  });

  it('refuses unknown and unsafe ids as not found', async () => {
    const root = await tempDir('ralph-state-');
    for (const id of ['nope', '../x', 'a/b']) {
      expect(() => readRunState(root, id)).toThrow(RunStateError);
    }
  });

  it('tasksHash ignores checkboxes but not titles', () => {
    const md = '## 1\n- [ ] 1.1 First\n- [ ] 1.2 Second\n';
    expect(tasksHash(md.replace('- [ ] 1.1', '- [x] 1.1'))).toBe(tasksHash(md));
    expect(tasksHash(md.replace(/\n/g, '\r\n'))).toBe(tasksHash(md));
    expect(tasksHash(md.replace('Second', 'Second, renamed'))).not.toBe(tasksHash(md));
  });

  it('lists resumable runs with remaining budget and attempts left', async () => {
    const root = await tempDir('ralph-state-');
    writeRunState(root, sampleState());
    writeRunState(root, sampleState({ runId: 'r2', status: 'finished' }));
    expect(listResumable(root)).toEqual([
      expect.objectContaining({ runId: 'r1', status: 'paused', remainingBudgetUsd: 3.8, unfinished: [{ taskId: '1.2', attemptsLeft: 1 }] }),
    ]);
  });
});

describe('Crash detection', () => {
  it('Running becomes interrupted (paused stays)', async () => {
    const root = await tempDir('ralph-state-');
    writeRunState(root, sampleState({ runId: 'run-a', status: 'running' }));
    writeRunState(root, sampleState({ runId: 'run-b', status: 'paused' }));
    await writeTree(root, { '.ralph/runs/run-a.jsonl': '{"type":"run_started","kind":"implement","runId":"run-a","seq":0,"ts":"x"}\n' });
    expect(markInterrupted(root)).toEqual(['run-a']);
    expect(readRunState(root, 'run-a').status).toBe('interrupted');
    expect(readRunState(root, 'run-b').status).toBe('paused');
    const lines = readFileSync(runLogPath(root, 'run-a'), 'utf8').trim().split('\n');
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ type: 'run_interrupted', seq: 1, reason: expect.stringContaining('server stopped') });
  });
});

describe.skipIf(!gitAvailable)('Runner writes state', () => {
  beforeAll(isolateGitConfig);

  it('Round trip', async () => {
    const root = await initRepo({
      'openspec/changes/demo/tasks.md': '## 1. S\n- [ ] 1.1 First\n- [ ] 1.2 Second\n',
      'openspec/changes/demo/proposal.md': '# Demo',
    });
    // 1.1 passes, 1.2 fails once and then passes.
    let n = 0;
    const exec: ExecFn = async () => (n++ === 1 ? { exitCode: 1, output: 'FAIL once' } : { exitCode: 0, output: 'ok' });
    const claude = fakeSpawnClaude((call) => ({ lines: [resultLine(0.1 * (call + 1))], onSpawn: (_a, cwd) => writeTree(cwd, { [`out-${call}.txt`]: 'x' }) }));
    const run = createRunner({ root, config: mergeConfig({ validators: [{ id: 'test', command: 't' }] }, []), change: 'demo', taskIds: ['1.1', '1.2'], mode: 'loop', deps: { spawnClaude: claude.spawnClaude, exec } });
    let snapshot: RunState | undefined;
    let head: string | undefined;
    let sawAttempt = false;
    run.subscribe((e) => {
      // The state is saved right after attempt_finished; read it at the next event.
      if (sawAttempt && !snapshot) {
        snapshot = readRunState(root, run.id);
        head = git(root, 'rev-parse', 'HEAD');
      }
      if (e.type === 'attempt_finished' && e.taskId === '1.2' && e.attempt === 1) sawAttempt = true;
    });
    expect(await run.start()).toBe('completed');
    expect(snapshot).toMatchObject({ status: 'running', taskStatus: { '1.1': 'done' }, attempts: { '1.1': 1, '1.2': 1 } });
    expect(snapshot!.totalCostUsd).toBeCloseTo(0.1 + 0.2, 6);
    expect(snapshot!.lastGoodCommit).toBe(head);
    expect(snapshot!.branch).toBe(git(root, 'branch', '--show-current'));
    const final = readRunState(root, run.id);
    expect(final).toMatchObject({ status: 'finished', taskStatus: { '1.1': 'done', '1.2': 'done' }, attempts: { '1.1': 1, '1.2': 2 } });
    expect(final.lastFailure).toBeUndefined();
    expect(existsSync(runStatePath(root, run.id))).toBe(true);
    // No prompts or Claude output in the state file.
    expect(readFileSync(runStatePath(root, run.id), 'utf8')).not.toContain('## Task');
  });
});

