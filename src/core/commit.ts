/**
 * Commit with AI: the diff text sent to Claude for a commit message. Likely-secret files are never
 * read or shown; lockfiles and binary files appear only in the stat.
 */
import { open } from 'node:fs/promises';
import path from 'node:path';
import { createGit, type DirtyFile, type GitRunner } from './git.js';
import { isSuspicious } from './git-setup.js';

export const COMMIT_DIFF_LIMIT = 8000;
export const TRUNCATED = '…(truncated)';
const LOCKFILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']);
const SNIFF_BYTES = 8192;

export interface CommitDiff {
  /** Stat, diff and new-file sections, at most COMMIT_DIFF_LIMIT characters. */
  text: string;
  /** The stat part alone (shown in the dialog). */
  stat: string;
  /** Selected files that were kept out because they may contain secrets. */
  excluded: string[];
}

export function isLockfile(file: string): boolean {
  return LOCKFILES.has(file.split('/').pop() ?? file);
}

const literal = (f: string): string => `:(literal)${f}`;

/** Reads up to `max` bytes; undefined when the file cannot be read. */
async function readHead(file: string, max: number): Promise<Buffer | undefined> {
  let handle;
  try {
    handle = await open(file, 'r');
    const buf = Buffer.alloc(max);
    const { bytesRead } = await handle.read(buf, 0, max, 0);
    return buf.subarray(0, bytesRead);
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}

export function truncate(text: string, limit = COMMIT_DIFF_LIMIT): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - TRUNCATED.length - 1)}\n${TRUNCATED}`;
}

/**
 * Builds the commit prompt diff for `files` (paths relative to the repo root, as git status gives
 * them). `dirty` is the current status list, used to tell untracked files apart.
 */
export async function buildCommitDiff(root: string, files: string[], dirty: DirtyFile[], gitRunner?: GitRunner): Promise<CommitDiff> {
  const git = createGit(root, gitRunner);
  const excluded = files.filter(isSuspicious);
  const safe = files.filter((f) => !isSuspicious(f));
  const untracked = new Set(dirty.filter((d) => d.status === '??').map((d) => d.path));
  const tracked = safe.filter((f) => !untracked.has(f));
  const statLines: string[] = [];
  const sections: string[] = [];

  if (tracked.length > 0) {
    const stat = (await git.must(['diff', 'HEAD', '--no-color', '--no-ext-diff', '--stat=100', '--', ...tracked.map(literal)])).trimEnd();
    if (stat) statLines.push(stat);
    const withHunks = tracked.filter((f) => !isLockfile(f));
    if (withHunks.length > 0) {
      const diff = (await git.must(['diff', 'HEAD', '--no-color', '--no-ext-diff', '--', ...withHunks.map(literal)])).trimEnd();
      if (diff) sections.push(diff);
    }
  }
  for (const f of safe.filter((x) => untracked.has(x))) {
    const head = await readHead(path.join(root, ...f.split('/')), SNIFF_BYTES + 1);
    const binary = head === undefined || head.subarray(0, SNIFF_BYTES).includes(0);
    statLines.push(` ${f} (new file${binary ? ', binary' : ''})`);
    if (binary || isLockfile(f)) continue;
    // Enough for the limit; the whole text is cut at COMMIT_DIFF_LIMIT anyway.
    const content = (await readHead(path.join(root, ...f.split('/')), COMMIT_DIFF_LIMIT))?.toString('utf8') ?? '';
    sections.push(`new file: ${f}\n${content}`);
  }

  const stat = statLines.join('\n');
  const text = truncate([stat, ...sections].filter((s) => s !== '').join('\n\n'));
  return { text, stat, excluded };
}
