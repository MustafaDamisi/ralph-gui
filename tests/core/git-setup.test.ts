import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { initRepository, makeInitialCommit, previewInitialCommit } from '../../src/core/git-setup.js';
import { git, gitAvailable, initRepo, isolateGitConfig } from './git-helpers.js';
import { tempDir, writeTree } from './helpers.js';

async function plain(files: Record<string, string>): Promise<string> {
  const dir = await tempDir('ralph-gitsetup-');
  await writeTree(dir, files);
  return dir;
}

describe.skipIf(!gitAvailable)('Git setup', () => {
  beforeAll(isolateGitConfig);

  it('Plain folder: repo on main, no commits, default .gitignore', async () => {
    const dir = await plain({ 'src/a.ts': 'x' });
    await initRepository(dir);
    expect(git(dir, 'rev-parse', '--is-inside-work-tree')).toBe('true');
    expect(git(dir, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    expect(() => git(dir, 'rev-parse', '--verify', 'HEAD')).toThrow();
    const ignore = await readFile(path.join(dir, '.gitignore'), 'utf8');
    for (const line of ['node_modules/', '.ralph/runs/', '.ralph/reviews/', '.env*']) expect(ignore.split('\n')).toContain(line);
  });

  it('Existing .gitignore kept, CRLF preserved, only missing lines added', async () => {
    const dir = await plain({ '.gitignore': 'dist\r\nnode_modules/\r\n' });
    await initRepository(dir);
    const ignore = await readFile(path.join(dir, '.gitignore'), 'utf8');
    expect(ignore).toBe('dist\r\nnode_modules/\r\n.ralph/runs/\r\n.ralph/reviews/\r\n.env*\r\n');
  });

  it('Already set up: throws, nothing changes', async () => {
    const dir = await initRepo({ 'a.txt': 'a' });
    await expect(initRepository(dir)).rejects.toThrow(/already/);
    await expect(readFile(path.join(dir, '.gitignore'), 'utf8')).rejects.toThrow();
  });

  it('Preview flags secrets and changes nothing', async () => {
    const dir = await plain({ 'src/a.ts': 'x', 'config/prod.key': 'k', 'node_modules/x.js': 'm', '.env.local': 'S=1', '.ralph/runs/r.jsonl': '{}' });
    await initRepository(dir);
    const before = git(dir, 'status', '--porcelain', '--untracked-files=all');
    const preview = await previewInitialCommit(dir);
    expect(preview.files).toEqual(expect.arrayContaining(['src/a.ts', 'config/prod.key', '.gitignore']));
    expect(preview.files).not.toContain('node_modules/x.js');
    expect(preview.files).not.toContain('.env.local');
    expect(preview.files.some((f) => f.startsWith('.ralph'))).toBe(false);
    expect(preview.suspicious).toEqual(['config/prod.key']);
    expect(preview.identity).toBeNull();
    expect(git(dir, 'status', '--porcelain', '--untracked-files=all')).toBe(before);
  });

  it('Commit with a new identity', async () => {
    const dir = await plain({ 'src/a.ts': 'x' });
    await initRepository(dir);
    const hash = await makeInitialCommit(dir, { name: 'Dev', email: 'dev@example.com' });
    expect(hash).toMatch(/^[0-9a-f]{40}$/);
    expect(git(dir, 'log', '-1', '--format=%s|%an <%ae>')).toBe('Initial commit|Dev <dev@example.com>');
    expect(git(dir, 'config', '--local', 'user.email')).toBe('dev@example.com');
    expect(git(dir, 'ls-files')).toContain('src/a.ts');
  });

  it('Suspicious files need confirmation', async () => {
    const dir = await plain({ 'config/prod.key': 'k' });
    await initRepository(dir);
    await expect(makeInitialCommit(dir, { name: 'Dev', email: 'dev@example.com' })).rejects.toThrow(/config\/prod\.key/);
    expect(() => git(dir, 'rev-parse', '--verify', 'HEAD')).toThrow();
    await makeInitialCommit(dir, { name: 'Dev', email: 'dev@example.com', confirmSuspicious: true });
    expect(git(dir, 'ls-files')).toContain('config/prod.key');
  });

  it('Missing identity refused', async () => {
    const dir = await plain({ 'a.txt': 'a' });
    await initRepository(dir);
    await expect(makeInitialCommit(dir, {})).rejects.toThrow(/name and email/);
    await expect(makeInitialCommit(dir, { name: 'Only name' })).rejects.toThrow(/name and a valid email/);
  });
});
