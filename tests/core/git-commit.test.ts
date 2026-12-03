import { chmodSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildCommitDiff, COMMIT_DIFF_LIMIT } from '../../src/core/commit.js';
import { createGit, defaultGitRunner, parsePorcelainZ, type GitRunner } from '../../src/core/git.js';
import { git, gitAvailable, initRepo, isolateGitConfig } from './git-helpers.js';
import { writeTree } from './helpers.js';

describe('parsePorcelainZ', () => {
  it('maps status letters and skips the old path of renames', () => {
    const out = [' M a.txt', 'D  b.txt', '?? c.txt', 'AM d.txt', 'R  new.txt', 'old.txt', 'MM e.txt', ''].join('\0');
    expect(parsePorcelainZ(out)).toEqual([
      { path: 'a.txt', status: 'M' },
      { path: 'b.txt', status: 'D' },
      { path: 'c.txt', status: '??' },
      { path: 'd.txt', status: 'A' },
      { path: 'new.txt', status: 'R' },
      { path: 'e.txt', status: 'M' },
    ]);
  });
});

describe.skipIf(!gitAvailable)('Git commit helpers', () => {
  beforeAll(isolateGitConfig);

  it('Statuses parsed', async () => {
    const root = await initRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    await writeTree(root, { 'a.txt': 'a2\n', 'c.txt': 'c\n', 'd.txt': 'd\n', '.ralph/runs/x.jsonl': '{}\n' });
    await rm(path.join(root, 'b.txt'));
    git(root, 'add', 'd.txt');
    const files = await createGit(root).dirtyFiles();
    expect(files.sort((x, y) => x.path.localeCompare(y.path))).toEqual([
      { path: 'a.txt', status: 'M' },
      { path: 'b.txt', status: 'D' },
      { path: 'c.txt', status: '??' },
      { path: 'd.txt', status: 'A' },
    ]);
  });

  it('Secrets and lockfiles stay out', async () => {
    const root = await initRepo({ 'src/a.ts': 'export const a = 1;\n', '.env.local': 'TOKEN=old\n', 'package-lock.json': '{"v":1}\n' });
    await writeTree(root, {
      'src/a.ts': 'export const a = 2; // HUNK_A\n',
      '.env.local': 'TOKEN=SECRET_VALUE\n',
      'package-lock.json': '{"v":2,"LOCK_CONTENT":true}\n',
      'src/b.ts': 'export const b = "NEW_B";\n',
    });
    const dirty = await createGit(root).dirtyFiles();
    const diff = await buildCommitDiff(root, dirty.map((d) => d.path), dirty);
    expect(diff.text).toContain('HUNK_A');
    expect(diff.text).toContain('NEW_B');
    expect(diff.text).toContain('package-lock.json');
    expect(diff.text).not.toContain('LOCK_CONTENT');
    expect(diff.text).not.toContain('.env');
    expect(diff.text).not.toContain('SECRET_VALUE');
    expect(diff.excluded).toEqual(['.env.local']);
  });

  it('Truncated', async () => {
    const root = await initRepo({ 'big.txt': 'x\n' });
    await writeTree(root, { 'big.txt': `${'line of text\n'.repeat(4000)}` });
    const dirty = await createGit(root).dirtyFiles();
    const diff = await buildCommitDiff(root, ['big.txt'], dirty);
    expect(diff.text.length).toBeLessThanOrEqual(COMMIT_DIFF_LIMIT);
    expect(diff.text.endsWith('…(truncated)')).toBe(true);
  });

  it('Binary untracked files appear only in the stat', async () => {
    const root = await initRepo({ 'a.txt': 'a\n' });
    writeFileSync(path.join(root, 'logo.png'), Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02]));
    const dirty = await createGit(root).dirtyFiles();
    const diff = await buildCommitDiff(root, ['logo.png'], dirty);
    expect(diff.stat).toContain('logo.png (new file, binary)');
    expect(diff.text).not.toContain('new file: logo.png');
  });

  it('Only selected files, hooks run', async () => {
    const root = await initRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    await writeTree(root, { 'a.txt': 'a2\n', 'b.txt': 'b2\n' });
    git(root, 'add', 'b.txt'); // staged but not selected: must stay out of the commit
    const calls: string[][] = [];
    const spy: GitRunner = (args, opts) => {
      calls.push(args);
      return defaultGitRunner(args, opts);
    };
    const g = createGit(root, spy);
    const hash = await g.commitSelected('fix: a\n\n- one', ['a.txt']);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(hash);
    expect(git(root, 'show', '--name-only', '--format=', 'HEAD')).toBe('a.txt');
    expect(git(root, 'log', '-1', '--format=%s%n%n%b')).toBe('fix: a\n\n- one');
    expect((await g.dirtyFiles()).map((f) => f.path)).toEqual(['b.txt']);
    expect(calls.some((a) => a.includes('--no-verify'))).toBe(false);
  });

  it('Hook failure', async () => {
    const root = await initRepo({ 'a.txt': 'a\n' });
    await writeTree(root, { 'a.txt': 'a2\n' });
    const hook = path.join(root, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\necho "lint failed"\nexit 1\n');
    chmodSync(hook, 0o755);
    const head = git(root, 'rev-parse', 'HEAD');
    await expect(createGit(root).commitSelected('fix: a', ['a.txt'])).rejects.toThrow(/lint failed/);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
  });
});
