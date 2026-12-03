import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/core/config.js';
import { createGit, GitConflictError } from '../../src/core/git.js';
import type { ExecFn } from '../../src/core/validators.js';
import { createTaskWorktree, removeRunWorktrees, removeTaskWorktree, repoKey, worktreesDir } from '../../src/core/worktree.js';
import { git, gitAvailable, initRepo, isolateGitConfig, status } from './git-helpers.js';
import { tempDir, writeTree } from './helpers.js';

const noExec: ExecFn = async () => ({ exitCode: 0, output: '' });

beforeEach(async () => {
  process.env.RALPH_GUI_HOME = await tempDir('ralph-home-');
});

describe('repoKey', () => {
  it('is the sanitized folder name plus 8 hex chars, stable per root', () => {
    expect(repoKey('/x/My Repo!')).toMatch(/^My-Repo--[0-9a-f]{8}$/);
    expect(repoKey('/x/a')).toBe(repoKey('/x/a'));
    expect(repoKey('/x/a')).not.toBe(repoKey('/y/a'));
  });
});

describe.skipIf(!gitAvailable)('Worktrees', () => {
  beforeAll(isolateGitConfig);

  it('created at a commit outside the repo, then removed', async () => {
    const root = await initRepo({ 'a.txt': 'a\n' });
    const head = git(root, 'rev-parse', 'HEAD');
    const wt = await createTaskWorktree({ root, runId: 'r1', taskId: '1.1', commit: head, setup: 'none', exec: noExec });
    expect(wt.dir.startsWith(worktreesDir(root))).toBe(true);
    expect(wt.dir.startsWith(root)).toBe(false);
    expect(readFileSync(path.join(wt.cwd, 'a.txt'), 'utf8')).toBe('a\n');
    expect(git(wt.cwd, 'rev-parse', 'HEAD')).toBe(head);
    await removeTaskWorktree(root, wt.dir);
    expect(existsSync(wt.dir)).toBe(false);
    expect(git(root, 'worktree', 'list').split('\n')).toHaveLength(1);
  });

  it('Linked node_modules: readable, never staged, and removal keeps the real one', async () => {
    const root = await initRepo({ '.gitignore': 'node_modules/\n', 'a.txt': 'a\n' });
    await writeTree(root, { 'node_modules/pkg/index.js': 'module.exports = 1;' });
    const wt = await createTaskWorktree({ root, runId: 'r1', taskId: '1.1', commit: git(root, 'rev-parse', 'HEAD'), setup: 'link', exec: noExec });
    expect(readFileSync(path.join(wt.cwd, 'node_modules/pkg/index.js'), 'utf8')).toBe('module.exports = 1;');
    // A Windows junction counts as a folder, so `node_modules/` in .gitignore already covers it (no explicit
    // exclude). A POSIX symlink is not a folder to git, so it is excluded explicitly. Either way it is never staged.
    expect(wt.exclude).toEqual(process.platform === 'win32' ? [] : ['node_modules']);
    const wtGit = createGit(wt.cwd, undefined, { exclude: wt.exclude });
    expect(await wtGit.dirtyPaths()).toEqual([]);
    await writeTree(wt.cwd, { 'a.txt': 'changed\n' });
    const commit = await wtGit.commitTask('1.1', 'x', 's');
    expect(git(wt.cwd, 'show', '--name-only', '--format=', commit)).toBe('a.txt');
    await removeTaskWorktree(root, wt.dir);
    expect(existsSync(wt.dir)).toBe(false);
    expect(readFileSync(path.join(root, 'node_modules/pkg/index.js'), 'utf8')).toBe('module.exports = 1;');
  });

  it('Linked node_modules without a .gitignore rule is excluded explicitly', async () => {
    const root = await initRepo({ 'a.txt': 'a\n' });
    await writeTree(root, { 'node_modules/pkg/index.js': 'x' });
    const wt = await createTaskWorktree({ root, runId: 'r2', taskId: '1.1', commit: git(root, 'rev-parse', 'HEAD'), setup: 'link', exec: noExec });
    expect(wt.exclude).toEqual(['node_modules']);
    const wtGit = createGit(wt.cwd, undefined, { exclude: wt.exclude });
    expect(await wtGit.dirtyPaths()).toEqual([]);
    await writeTree(wt.cwd, { 'a.txt': 'b\n' });
    const commit = await wtGit.commitTask('1.1', 'x', 's');
    expect(git(wt.cwd, 'show', '--name-only', '--format=', commit)).toBe('a.txt');
    await removeTaskWorktree(root, wt.dir);
    expect(readFileSync(path.join(root, 'node_modules/pkg/index.js'), 'utf8')).toBe('x');
  });

  it('setup command runs in the worktree; a failing one reports its output', async () => {
    const root = await initRepo({ 'a.txt': 'a\n' });
    const seen: Array<{ command: string; cwd: string }> = [];
    const exec: ExecFn = async (command, { cwd }) => {
      seen.push({ command, cwd });
      return command === 'npm ci' ? { exitCode: 0, output: 'ok' } : { exitCode: 1, output: 'boom: missing lockfile' };
    };
    const wt = await createTaskWorktree({ root, runId: 'r1', taskId: '1.1', commit: git(root, 'rev-parse', 'HEAD'), setup: 'npm ci', exec });
    expect(seen).toEqual([{ command: 'npm ci', cwd: wt.cwd }]);
    await expect(createTaskWorktree({ root, runId: 'r1', taskId: '1.2', commit: git(root, 'rev-parse', 'HEAD'), setup: 'make deps', exec })).rejects.toThrow(/boom: missing lockfile/);
    await removeRunWorktrees(root, 'r1');
    expect(existsSync(wt.dir)).toBe(false);
  });

  it('cherry-pick: clean commits apply; conflicts abort and leave a clean tree', async () => {
    const root = await initRepo({ 'a.txt': 'one\n', 'b.txt': 'b\n' });
    const head = git(root, 'rev-parse', 'HEAD');
    const g = createGit(root);
    const w1 = await createTaskWorktree({ root, runId: 'r', taskId: '1', commit: head, setup: 'none', exec: noExec });
    const w2 = await createTaskWorktree({ root, runId: 'r', taskId: '2', commit: head, setup: 'none', exec: noExec });
    await writeTree(w1.cwd, { 'a.txt': 'from 1\n' });
    await writeTree(w2.cwd, { 'a.txt': 'from 2\n' });
    const c1 = await createGit(w1.cwd).commitTask('1', 'one', 's');
    const c2 = await createGit(w2.cwd).commitTask('2', 'two', 's');
    await g.cherryPick(c1);
    expect(readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('from 1\n');
    await expect(g.cherryPick(c2)).rejects.toBeInstanceOf(GitConflictError);
    expect(status(root)).toBe('');
    await writeTree(root, { 'b.txt': 'amended\n' });
    const amended = await g.amendAll();
    expect(git(root, 'show', '--name-only', '--format=%s', amended).split('\n').filter(Boolean)).toEqual(['ralph: 1 one', 'a.txt', 'b.txt']);
    await removeRunWorktrees(root, 'r');
  });
});

describe('Worktree setup setting', () => {
  it('Default and command', async () => {
    const dir = await tempDir();
    expect((await loadConfig(dir)).worktreeSetup).toBe('link');
    await writeTree(dir, { '.ralph/config.json': '{"worktreeSetup": "npm ci"}' });
    expect((await loadConfig(dir)).worktreeSetup).toBe('npm ci');
    await writeTree(dir, { '.ralph/config.json': '{"worktreeSetup": ""}' });
    await expect(loadConfig(dir)).rejects.toThrow(/worktreeSetup/);
  });
});
