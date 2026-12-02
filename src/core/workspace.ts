import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig, type RalphConfig } from './config.js';

export interface Workspace {
  root: string;
  hasOpenSpec: boolean;
  /** Folder names under `openspec/changes/` that contain a `tasks.md`, sorted by name. */
  changes: string[];
  config: RalphConfig;
}

export const PROJECT_MD_STUB = `# Project Context

Describe this project for the AI assistant: what it is, who uses it, and why.

## Stack
- Language:
- Frameworks:
- Package manager:
- Tests:

## Conventions
- Coding style, naming, folder layout.
- How to run checks (for example \`npm test\`).
`;

async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

export function changesDir(root: string): string {
  return path.join(root, 'openspec', 'changes');
}

/** Change folders (direct children of `openspec/changes/`) that contain a `tasks.md`, sorted. */
export async function listChanges(root: string): Promise<string[]> {
  const dir = changesDir(root);
  let entries: string[];
  try {
    entries = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const withTasks: string[] = [];
  for (const name of entries) {
    if (await isFile(path.join(dir, name, 'tasks.md'))) withTasks.push(name);
  }
  return withTasks.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export async function openWorkspace(inputPath: string): Promise<Workspace> {
  const root = path.resolve(inputPath);
  if (!(await isDirectory(root))) {
    throw new Error(`${root} is not a directory`);
  }
  const hasOpenSpec = await isDirectory(path.join(root, 'openspec'));
  const changes = hasOpenSpec ? await listChanges(root) : [];
  const config = await loadConfig(root);
  return { root, hasOpenSpec, changes, config };
}

/**
 * Creates `openspec/{specs,changes,archive}` and a stub `openspec/project.md` if missing.
 * Never modifies or deletes an existing file.
 */
export async function initOpenSpec(root: string): Promise<void> {
  const base = path.join(root, 'openspec');
  for (const sub of ['specs', 'changes', 'archive']) {
    await mkdir(path.join(base, sub), { recursive: true });
  }
  try {
    await writeFile(path.join(base, 'project.md'), PROJECT_MD_STUB, { flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
}
