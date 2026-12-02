import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface RecentEntry {
  path: string;
  openedAt: string;
}

export const MAX_RECENT = 10;

/** Where Ralph GUI keeps per-user state: `$RALPH_GUI_HOME` or `~/.ralph-gui`. */
export function ralphHome(): string {
  return process.env.RALPH_GUI_HOME || path.join(os.homedir(), '.ralph-gui');
}

function recentFile(): string {
  return path.join(ralphHome(), 'recent.json');
}

function sameKey(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

async function readRaw(): Promise<RecentEntry[]> {
  try {
    const data: unknown = JSON.parse(await readFile(recentFile(), 'utf8'));
    if (!Array.isArray(data)) return [];
    return data.filter(
      (e): e is RecentEntry => typeof e === 'object' && e !== null && typeof (e as RecentEntry).path === 'string' && typeof (e as RecentEntry).openedAt === 'string',
    );
  } catch {
    return [];
  }
}

/** Recent roots, most recent first; folders that no longer exist are left out. */
export async function readRecent(): Promise<RecentEntry[]> {
  return (await readRaw()).filter((e) => existsSync(e.path) && isDirectory(e.path));
}

/** Moves `root` to the front of the list (deduplicated, at most 10 entries). */
export async function recordRecent(root: string, now: Date = new Date()): Promise<RecentEntry[]> {
  const resolved = path.resolve(root);
  const key = sameKey(resolved);
  const next = [{ path: resolved, openedAt: now.toISOString() }, ...(await readRaw()).filter((e) => sameKey(e.path) !== key)].slice(0, MAX_RECENT);
  const file = recentFile();
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  await rename(tmp, file);
  return next;
}
