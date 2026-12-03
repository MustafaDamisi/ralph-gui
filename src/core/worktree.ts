/**
 * Per-task git worktrees for parallel agents, kept outside the repo under
 * `<ralphHome>/worktrees/<repoKey>/<runId>-<taskId>` so the repo's own tools never see them.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, readdir, rm, symlink, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createGit, type GitRunner } from './git.js';
import { ralphHome } from './recent.js';
import type { ExecFn } from './validators.js';
import { LANGUAGE_NAMES, type ProjectLanguage } from './language.js';

export class WorktreeSetupError extends Error {
  override name = 'WorktreeSetupError';
}

export function repoKey(root: string): string {
  const resolved = path.resolve(root);
  const name = path.basename(resolved).replace(/[^A-Za-z0-9._-]/g, '-') || 'repo';
  const hash = createHash('sha256').update(process.platform === 'win32' ? resolved.toLowerCase() : resolved).digest('hex').slice(0, 8);
  return `${name}-${hash}`;
}

export function worktreesDir(root: string): string {
  return path.join(ralphHome(), 'worktrees', repoKey(root));
}

export function worktreePath(root: string, runId: string, taskId: string): string {
  return path.join(worktreesDir(root), `${runId}-${taskId}`);
}

export interface TaskWorktree {
  /** The worktree's top folder. */
  dir: string;
  /** Where the workspace root lives inside it (differs when the root is a subfolder of the repo). */
  cwd: string;
  /** The commit it was created at. */
  base: string;
  /** Paths (relative to cwd) that must never be staged, e.g. a linked node_modules. */
  exclude: string[];
}

async function isLink(p: string): Promise<boolean> {
  try {
    return (await lstat(p)).isSymbolicLink();
  } catch {
    return false;
  }
}

export interface CreateWorktreeOptions {
  root: string;
  runId: string;
  taskId: string;
  commit: string;
  /** `"link"`, `"none"`, or a setup command run in the worktree. */
  setup: string;
  exec: ExecFn;
  gitRunner?: GitRunner | undefined;
}

export async function createTaskWorktree(o: CreateWorktreeOptions): Promise<TaskWorktree> {
  const git = createGit(o.root, o.gitRunner);
  const dir = worktreePath(o.root, o.runId, o.taskId);
  if (existsSync(dir)) await removeTaskWorktree(o.root, dir, o.gitRunner);
  await git.worktreeAdd(dir, o.commit);
  const cwd = path.join(dir, await git.prefix());
  const wt: TaskWorktree = { dir, cwd, base: o.commit, exclude: [] };
  await applyWorktreeSetup(o.root, wt, o.setup, o.exec, o.gitRunner);
  return wt;
}

/** Applies `worktreeSetup` to a fresh worktree: link node_modules, nothing, or run a setup command. */
/** Why `link` links nothing for a language (its dependency folder is not portable or not per-repo). */
export function linkSkippedNote(language: ProjectLanguage): string | undefined {
  if (language === 'node' || language === 'unknown') return undefined;
  if (language === 'python') return 'Python worktrees do not link .venv (it holds absolute paths); set worktreeSetup to a command such as "pip install -e ." if the tests need it.';
  return `${LANGUAGE_NAMES[language]} worktrees link nothing: its dependency caches are global, not per repository.`;
}

/**
 * Prepares a task worktree. `link` links node_modules for Node (and unknown) repos only; for other
 * languages it links nothing and returns the note to log. Any other string runs as a setup command.
 */
export async function applyWorktreeSetup(
  root: string,
  wt: TaskWorktree,
  setup: string,
  exec: ExecFn,
  gitRunner?: GitRunner,
  language: ProjectLanguage = 'node',
): Promise<string | undefined> {
  if (setup === 'link') {
    const skipped = linkSkippedNote(language);
    if (skipped) return skipped;
    const source = path.join(root, 'node_modules');
    const target = path.join(wt.cwd, 'node_modules');
    if (existsSync(source) && !existsSync(target)) {
      await symlink(source, target, process.platform === 'win32' ? 'junction' : 'dir');
      // A link is not a directory to git, so `node_modules/` rules may not cover it. Exclude it explicitly
      // only when git does not already ignore it (git rejects explicit excludes of ignored paths).
      const ignored = (await createGit(wt.cwd, gitRunner).exec(['check-ignore', '-q', 'node_modules'])).exitCode === 0;
      if (!ignored) wt.exclude.push('node_modules');
    }
  } else if (setup !== 'none') {
    const res = await exec(setup, { cwd: wt.cwd });
    if (res.exitCode !== 0) throw new WorktreeSetupError(`Worktree setup "${setup}" failed:\n${res.output}`);
  }
  return undefined;
}

/** Removes a worktree. A linked node_modules is unlinked first so the repo's own copy is never touched. */
export async function removeTaskWorktree(root: string, dir: string, gitRunner?: GitRunner): Promise<void> {
  const git = createGit(root, gitRunner);
  let cwd = dir;
  try {
    cwd = path.join(dir, await git.prefix());
  } catch {
    // keep dir
  }
  for (const candidate of new Set([path.join(cwd, 'node_modules'), path.join(dir, 'node_modules')])) {
    if (await isLink(candidate)) await unlink(candidate);
  }
  await git.worktreeRemove(dir);
  if (existsSync(dir)) await rm(dir, { recursive: true, force: true });
}

/** Removes every worktree of a run (also used at the start of a run to clear crash leftovers). */
export async function removeRunWorktrees(root: string, runId: string | undefined, gitRunner?: GitRunner): Promise<void> {
  const base = worktreesDir(root);
  let names: string[];
  try {
    names = await readdir(base);
  } catch {
    names = [];
  }
  for (const name of names) {
    if (runId === undefined || name.startsWith(`${runId}-`)) await removeTaskWorktree(root, path.join(base, name), gitRunner);
  }
  await createGit(root, gitRunner).worktreePrune();
}

/**
 * Removes every worktree folder of this repo whose run is not in `keepRunIds` (a server killed
 * mid-run leaves them behind), then prunes git's worktree list. Returns the removed folders.
 * A linked node_modules is only unlinked, never the repo's own copy.
 */
export async function pruneWorktrees(root: string, options: { keepRunIds: readonly string[] }, gitRunner?: GitRunner): Promise<string[]> {
  const base = worktreesDir(root);
  let names: string[];
  try {
    names = await readdir(base);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of names) {
    if (options.keepRunIds.some((id) => name.startsWith(`${id}-`))) continue;
    const dir = path.join(base, name);
    try {
      await removeTaskWorktree(root, dir, gitRunner);
    } catch {
      // Not a registered worktree any more (or git is gone): unlink node_modules, then delete the folder.
      const nm = path.join(dir, 'node_modules');
      if (await isLink(nm)) await unlink(nm).catch(() => undefined);
      await rm(dir, { recursive: true, force: true });
    }
    removed.push(dir);
  }
  if (removed.length > 0) await createGit(root, gitRunner).worktreePrune().catch(() => undefined);
  return removed;
}
