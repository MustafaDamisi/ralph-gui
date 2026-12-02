import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tempDir, writeTree } from './helpers.js';

export const gitAvailable = ((): boolean => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/** Points git at an empty global config so the developer's settings never leak into tests. */
export function isolateGitConfig(): void {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ralph-gitcfg-'));
  const file = path.join(dir, 'gitconfig');
  writeFileSync(file, '');
  process.env.GIT_CONFIG_GLOBAL = file;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** A temp repo on `main` with one commit containing `files`, and a local test identity. */
export async function initRepo(files: Record<string, string>, { identity = true } = {}): Promise<string> {
  const dir = await tempDir('ralph-git-');
  git(dir, 'init', '-q', '-b', 'main');
  if (identity) {
    git(dir, 'config', 'user.name', 'Test');
    git(dir, 'config', 'user.email', 'test@example.com');
  }
  await writeTree(dir, files);
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=Seed', '-c', 'user.email=seed@example.com', 'commit', '-q', '-m', 'base');
  return dir;
}

export function status(cwd: string): string {
  return git(cwd, 'status', '--porcelain', '--', '.', ':(exclude).ralph');
}
