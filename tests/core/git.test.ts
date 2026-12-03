import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createGit, GitConflictError, parseNumstat, type GitRunner } from '../../src/core/git.js';
import { writeTree } from './helpers.js';
import { git, gitAvailable, initRepo, isolateGitConfig, status } from './git-helpers.js';

describe('Git wrapper (spy runner)', () => {
  it('No shell: commit message passed verbatim as one argument', async () => {
    const calls: string[][] = [];
    const run: GitRunner = async (args) => {
      calls.push(args);
      if (args[0] === 'config') return { exitCode: 0, stdout: 'me@example.com\n', stderr: '' };
      if (args[0] === 'check-ignore') return { exitCode: 1, stdout: '', stderr: '' }; // .ralph is not ignored here
      return { exitCode: 0, stdout: 'abc123\n', stderr: '' };
    };
    await createGit('/repo', run).commitTask('1.1', 'Use "quotes" & $vars', 's1');
    const commit = calls.find((a) => a.includes('commit'))!;
    expect(commit).toContain('ralph: 1.1 Use "quotes" & $vars');
    expect(commit).toContain('--no-verify');
    expect(commit[commit.indexOf('-m', commit.indexOf('-m') + 1) + 1]).toBe('Ralph-Session: s1\nRalph-Task: 1.1');
    expect(calls.find((a) => a[0] === 'add')).toEqual(['add', '-A', '--', '.', ':(exclude).ralph']);
  });

  it('parses numstat including binary entries', () => {
    expect(parseNumstat('1\t2\tsrc/a.ts\n-\t-\timg.png\n')).toEqual([
      { path: 'src/a.ts', additions: 1, deletions: 2 },
      { path: 'img.png', additions: 0, deletions: 0 },
    ]);
  });
});

describe.skipIf(!gitAvailable)('Git wrapper (real git)', () => {
  beforeAll(isolateGitConfig);

  it('Fallback identity when user.email is unset', async () => {
    const dir = await initRepo({ 'a.txt': 'a\n' }, { identity: false });
    await writeTree(dir, { 'a.txt': 'b\n' });
    await createGit(dir).commitTask('1.1', 'Change a', 's1');
    expect(git(dir, 'log', '-1', '--format=%ae')).toBe('ralph-gui@localhost');
  });

  it('Diff of one task: numstat and text, excluding .ralph', async () => {
    const dir = await initRepo({ 'src/a.ts': 'a\n' });
    const g = createGit(dir);
    await writeTree(dir, { 'src/a.ts': 'b\n', '.ralph/runs/x.jsonl': '{}\n' });
    const commit = await g.commitTask('1.1', 'Change a', 's1');
    expect(await g.numstat(commit)).toEqual([{ path: 'src/a.ts', additions: 1, deletions: 1 }]);
    const text = await g.diff(commit);
    expect(text).toContain('-a');
    expect(text).toContain('+b');
    expect(git(dir, 'ls-files')).not.toContain('.ralph');
    expect(git(dir, 'log', '-1', '--format=%B')).toContain('Ralph-Task: 1.1');
  });

  it('reports branch, dirt (ignoring .ralph), reset and clean', async () => {
    const dir = await initRepo({ '.gitignore': 'node_modules/\n', 'a.txt': 'a\n' });
    const g = createGit(dir);
    expect(await g.isRepo()).toBe(true);
    expect(await g.hasCommits()).toBe(true);
    expect(await g.currentBranch()).toBe('main');
    const base = await g.headCommit();
    await writeTree(dir, { '.ralph/runs/r.jsonl': '{}', 'node_modules/x.js': '1' });
    expect(await g.dirtyPaths()).toEqual([]);
    await writeTree(dir, { 'a.txt': 'changed\n', 'new/file.txt': 'x' });
    expect((await g.dirtyPaths()).sort()).toEqual(['a.txt', 'new/file.txt']);
    await g.resetHard(base);
    expect(await g.dirtyPaths()).toEqual([]);
    expect(await readFile(path.join(dir, 'node_modules/x.js'), 'utf8')).toBe('1');
    expect(await readFile(path.join(dir, '.ralph/runs/r.jsonl'), 'utf8')).toBe('{}');
  });

  it('revert conflict aborts and leaves the branch unchanged', async () => {
    const dir = await initRepo({ 'a.txt': 'one\n' });
    const g = createGit(dir);
    await writeTree(dir, { 'a.txt': 'two\n' });
    const first = await g.commitTask('1.1', 'two', 's');
    await writeTree(dir, { 'a.txt': 'three\n' });
    const second = await g.commitTask('1.2', 'three', 's');
    await expect(g.revert(first)).rejects.toBeInstanceOf(GitConflictError);
    expect(await g.headCommit()).toBe(second);
    expect(status(dir)).toBe('');
    // reverting the latest works
    await g.revert(second);
    expect(await readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('two\n');
  });

  it('merge conflict aborts', async () => {
    const dir = await initRepo({ 'a.txt': 'one\n' });
    const g = createGit(dir);
    await g.createBranch('ralph/x');
    await writeTree(dir, { 'a.txt': 'branch\n' });
    await g.commitTask('1.1', 'branch', 'x');
    await g.checkout('main');
    await writeTree(dir, { 'a.txt': 'main\n' });
    git(dir, 'commit', '-qam', 'main change');
    await expect(g.merge('ralph/x', 'merge')).rejects.toBeInstanceOf(GitConflictError);
    expect(status(dir)).toBe('');
    expect(await g.currentBranch()).toBe('main');
  });
});
