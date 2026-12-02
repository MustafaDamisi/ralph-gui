/** Turning a plain folder into a git repo with a reviewed first commit. */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createGit, EXCLUDE_RALPH, type GitRunner } from './git.js';

export const DEFAULT_GITIGNORE_LINES = ['node_modules/', '.ralph/runs/', '.ralph/reviews/', '.env*'] as const;

/** File-name patterns that often hold secrets; matched against the base name. */
export const SUSPICIOUS_PATTERNS: readonly RegExp[] = [/^\.env/i, /\.pem$/i, /\.key$/i, /^id_rsa/i, /credentials.*\.json$/i];

export class GitSetupError extends Error {
  override name = 'GitSetupError';
}

export interface InitialCommitPreview {
  files: string[];
  suspicious: string[];
  identity: { name: string; email: string } | null;
}

export function isSuspicious(file: string): boolean {
  const base = file.split('/').pop() ?? file;
  return SUSPICIOUS_PATTERNS.some((re) => re.test(base));
}

/** Appends missing default lines to .gitignore, keeping existing content and line endings. */
export async function ensureGitignore(root: string): Promise<string[]> {
  const file = path.join(root, '.gitignore');
  let content: string;
  try {
    content = await readFile(file, 'utf8');
  } catch {
    content = '';
  }
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const present = new Set(content.split(/\r?\n/).map((l) => l.trim()));
  const missing = DEFAULT_GITIGNORE_LINES.filter((l) => !present.has(l));
  if (missing.length === 0) return [];
  const prefix = content === '' || content.endsWith('\n') ? content : content + eol;
  await writeFile(file, `${prefix}${missing.join(eol)}${eol}`, 'utf8');
  return missing;
}

export async function initRepository(root: string, gitRunner?: GitRunner): Promise<void> {
  const git = createGit(root, gitRunner);
  if (await git.isRepo()) {
    if (await git.hasCommits()) throw new GitSetupError('This folder is already a git repository with commits.');
  } else {
    await git.init();
  }
  await ensureGitignore(root);
}

export async function previewInitialCommit(root: string, gitRunner?: GitRunner): Promise<InitialCommitPreview> {
  const git = createGit(root, gitRunner);
  if (!(await git.isRepo())) throw new GitSetupError('This folder is not a git repository yet. Initialize git first.');
  if (await git.hasCommits()) throw new GitSetupError('This repository already has commits.');
  const files = await git.addDryRun();
  const name = await git.configGet('user.name');
  const email = await git.configGet('user.email');
  return { files, suspicious: files.filter(isSuspicious), identity: name && email ? { name, email } : null };
}

export interface InitialCommitOptions {
  name?: string;
  email?: string;
  confirmSuspicious?: boolean;
}

/** Commits everything from the preview as "Initial commit". Hooks run; no fallback identity. */
export async function makeInitialCommit(root: string, options: InitialCommitOptions, gitRunner?: GitRunner): Promise<string> {
  const git = createGit(root, gitRunner);
  const preview = await previewInitialCommit(root, gitRunner);
  if (preview.suspicious.length > 0 && options.confirmSuspicious !== true) {
    throw new GitSetupError(`Check these files before committing (they may contain secrets): ${preview.suspicious.join(', ')}`);
  }
  const name = options.name?.trim();
  const email = options.email?.trim();
  if (name || email) {
    if (!name || !email || !email.includes('@')) throw new GitSetupError('Give both a name and a valid email for the first commit.');
    await git.configSetLocal('user.name', name);
    await git.configSetLocal('user.email', email);
  } else if (!preview.identity) {
    throw new GitSetupError('Git needs your name and email for the first commit.');
  }
  await git.must(['add', '-A', '--', '.', EXCLUDE_RALPH]);
  await git.must(['commit', '-q', '-m', 'Initial commit']);
  return git.headCommit();
}
