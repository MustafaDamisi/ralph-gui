import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { changesDir } from './workspace.js';
import { parseTasks, type Task } from './tasks-file.js';

export interface ChangeFile {
  /** Path relative to the change folder, with forward slashes (e.g. `specs/api/spec.md`). */
  path: string;
  content: string;
}

export interface ChangeDetails {
  name: string;
  proposal: string | null;
  tasksMd: string;
  tasks: Task[];
  specs: ChangeFile[];
}

/** Change names are single folder names: no separators, no dot-segments. */
export function isValidChangeName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.includes('..');
}

export function changeDir(root: string, name: string): string {
  if (!isValidChangeName(name)) throw new Error(`Invalid change name: ${name}`);
  return path.join(changesDir(root), name);
}

export function tasksPath(root: string, change: string): string {
  return path.join(changeDir(root, change), 'tasks.md');
}

async function readOptional(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

async function walkMarkdown(dir: string, rel: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const out: string[] = [];
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const relPath = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walkMarkdown(path.join(dir, e.name), relPath)));
    else if (e.isFile() && e.name.endsWith('.md')) out.push(relPath);
  }
  return out;
}

/** Spec delta files of a change, relative to the change folder (`specs/<domain>/spec.md`, ...). */
export async function listSpecFiles(root: string, change: string): Promise<string[]> {
  return walkMarkdown(path.join(changeDir(root, change), 'specs'), 'specs');
}

/** Repo-relative paths of the proposal and spec deltas, for the implement prompt. */
export async function contextPaths(root: string, change: string): Promise<string[]> {
  const base = `openspec/changes/${change}`;
  const paths: string[] = [];
  if ((await readOptional(path.join(changeDir(root, change), 'proposal.md'))) !== null) paths.push(`${base}/proposal.md`);
  for (const p of await listSpecFiles(root, change)) paths.push(`${base}/${p}`);
  return paths;
}

export async function readChange(root: string, name: string): Promise<ChangeDetails | null> {
  const dir = changeDir(root, name);
  const tasksMd = await readOptional(path.join(dir, 'tasks.md'));
  if (tasksMd === null) return null;
  const proposal = await readOptional(path.join(dir, 'proposal.md'));
  const specs: ChangeFile[] = [];
  for (const p of await listSpecFiles(root, name)) {
    specs.push({ path: p, content: (await readOptional(path.join(dir, ...p.split('/')))) ?? '' });
  }
  return { name, proposal, tasksMd, tasks: parseTasks(tasksMd), specs };
}

/**
 * Resolves a file path inside a change folder. Returns undefined when it would escape
 * the folder (path traversal) or point at the folder itself.
 */
export function resolveInsideChange(root: string, change: string, relPath: string): string | undefined {
  if (typeof relPath !== 'string' || relPath === '' || relPath.includes('\0')) return undefined;
  const dir = changeDir(root, change);
  const resolved = path.resolve(dir, relPath);
  return resolved.startsWith(dir + path.sep) ? resolved : undefined;
}
