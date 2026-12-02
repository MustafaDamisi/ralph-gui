import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeConfig } from '../../src/core/config.js';
import { createRunner } from '../../src/core/runner.js';
import type { ExecFn } from '../../src/core/validators.js';
import { fakeSpawnClaude, resultLine, type Script } from '../fakes/fake-claude.js';
import { git, gitAvailable, initRepo, isolateGitConfig, status } from './git-helpers.js';
import { tempDir, writeTree } from './helpers.js';

const WAIT = { timeout: 15_000, interval: 20 };
const TASKS = '## 1. S\n- [ ] 1.1 First\n- [ ] 1.2 Second\n';
const pass: ExecFn = async () => ({ exitCode: 0, output: 'ok' });
const taskOf = (args: string[]): string => /## Task (\d+(?:\.\d+)*)/.exec(args[1] ?? '')?.[1] ?? '?';
const isResolution = (args: string[]): boolean => (args[1] ?? '').includes('now contain git conflict markers');

beforeEach(async () => {
  process.env.RALPH_GUI_HOME = await tempDir('ralph-home-');
});

describe.skipIf(!gitAvailable)('Conflict resolution', () => {
  beforeAll(isolateGitConfig);

  it('Resolution reuses the previous work on the newer HEAD', async () => {
    const root = await initRepo({ 'a.txt': 'base\n', 'openspec/changes/demo/tasks.md': TASKS });
    const seen: { head?: string; b?: boolean; markers?: boolean; prompt?: string } = {};
    const claude = fakeSpawnClaude((_n, args): Script => {
      if (taskOf(args) === '1.1') return { lines: [resultLine(0.1)], onSpawn: (_a, cwd) => writeTree(cwd, { 'a.txt': 'one\n' }) };
      if (isResolution(args)) {
        return {
          lines: [resultLine(0.1)],
          onSpawn: async (a, cwd) => {
            seen.head = git(cwd, 'rev-parse', 'HEAD');
            seen.b = existsSync(path.join(cwd, 'b.txt'));
            seen.markers = readFileSync(path.join(cwd, 'a.txt'), 'utf8').includes('<<<<<<<');
            seen.prompt = a[1];
            await writeTree(cwd, { 'a.txt': 'one\ntwo\n' });
          },
        };
      }
      return { hang: true, onSpawn: (_a, cwd) => writeTree(cwd, { 'a.txt': 'two\n', 'b.txt': 'b\n' }) };
    });
    const run = createRunner({ root, config: mergeConfig({ validators: [{ id: 't', command: 't' }], worktreeSetup: 'none' }, []), change: 'demo', taskIds: ['1.1', '1.2'], mode: 'loop', agents: 2, deps: { spawnClaude: claude.spawnClaude, exec: pass } });
    const done = run.start();
    await vi.waitFor(() => expect(run.getTaskStatus('1.1')).toBe('done'), WAIT);
    const landedHead = git(root, 'rev-parse', 'HEAD');
    claude.calls.find((c) => taskOf(c.args) === '1.2')!.child.exit(0);
    expect(await done).toBe('completed');

    expect(seen.head).toBe(landedHead);
    expect(seen.b).toBe(true);
    expect(seen.markers).toBe(true);
    expect(seen.prompt?.toLowerCase()).toContain('remove every conflict marker');
    expect(seen.prompt).toContain('a.txt');
    expect(run.events.find((e) => e.type === 'conflict_retry')).toMatchObject({ taskId: '1.2', retry: 1, max: 3, files: ['a.txt'] });
    expect(readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('one\ntwo\n');
    expect(readFileSync(path.join(root, 'b.txt'), 'utf8')).toBe('b\n');
    expect(status(root)).toBe('');
  });

  it('Leftover markers fail the attempt, then the task finishes normally', async () => {
    const root = await initRepo({ 'a.txt': 'base\n', 'openspec/changes/demo/tasks.md': TASKS });
    let calls12 = 0;
    const prompts12: string[] = [];
    const claude = fakeSpawnClaude((_n, args): Script => {
      if (taskOf(args) === '1.1') return { lines: [resultLine(0.1)], onSpawn: (_a, cwd) => writeTree(cwd, { 'a.txt': 'one\n' }) };
      calls12 += 1;
      prompts12.push(args[1]!);
      if (calls12 === 1) return { hang: true, onSpawn: (_a, cwd) => writeTree(cwd, { 'a.txt': 'two\n' }) };
      if (calls12 === 2) return { lines: [resultLine(0.1)] }; // resolution that leaves the markers in place
      return { lines: [resultLine(0.1)], onSpawn: (_a, cwd) => writeTree(cwd, { 'a.txt': 'merged\n' }) };
    });
    const run = createRunner({ root, config: mergeConfig({ validators: [{ id: 't', command: 't' }], worktreeSetup: 'none' }, []), change: 'demo', taskIds: ['1.1', '1.2'], mode: 'loop', agents: 2, deps: { spawnClaude: claude.spawnClaude, exec: pass } });
    const done = run.start();
    await vi.waitFor(() => expect(run.getTaskStatus('1.1')).toBe('done'), WAIT);
    claude.calls.find((c) => taskOf(c.args) === '1.2')!.child.exit(0);
    expect(await done).toBe('completed');
    expect(isResolution(['', prompts12[1]!])).toBe(true);
    expect(prompts12[2]).toContain('Previous attempt failed');
    expect(prompts12[2]).toContain('conflict-markers');
    expect(prompts12[2]).toContain('a.txt');
    expect(run.getTaskStatus('1.2')).toBe('done');
    expect(readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('merged\n');
    expect(git(root, 'log', '-1', '--format=%B')).not.toContain('<<<<<<<');
  });
});
