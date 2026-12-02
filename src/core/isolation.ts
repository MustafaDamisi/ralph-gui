import type { Isolation, RalphConfig } from './config.js';
import { createGit, type GitRunner } from './git.js';

export const NO_UNDO_WARNING = 'No undo: changes are made in place. Use a git repository with isolation "branch" to review and revert each task.';

/** A reason an implement run cannot start (maps to HTTP 400). Nothing has been changed. */
export class PreconditionError extends Error {
  override name = 'PreconditionError';
}

export interface IsolationPlan {
  isolation: Isolation;
  warning?: string;
  /** Uncommitted files inside the selected change's folder, to commit as `ralph: plan <change>`. */
  planPaths: string[];
}

/**
 * Decides the effective isolation and checks branch-mode preconditions without changing anything.
 * Uncommitted changes are allowed only under `.ralph/` (ignored) and `openspec/changes/<change>/`.
 */
export async function checkPreconditions(root: string, config: Pick<RalphConfig, 'isolation'>, change: string, gitRunner?: GitRunner): Promise<IsolationPlan> {
  if (config.isolation === 'none') return { isolation: 'none', warning: NO_UNDO_WARNING, planPaths: [] };
  const git = createGit(root, gitRunner);
  if (!(await git.isRepo())) return { isolation: 'none', warning: `Not a git repository. ${NO_UNDO_WARNING}`, planPaths: [] };
  if (!(await git.hasCommits())) {
    throw new PreconditionError('This repository has no commits yet. Make a first commit so Ralph GUI can create a run branch you can review and undo.');
  }
  if ((await git.currentBranch()) === undefined) {
    throw new PreconditionError('HEAD is detached. Check out a branch first so the run has a base branch to merge back into.');
  }
  const prefix = `${await git.prefix()}openspec/changes/${change}/`;
  const dirty = await git.dirtyPaths();
  const outside = dirty.filter((p) => !p.startsWith(prefix));
  if (outside.length > 0) {
    const list = outside.slice(0, 5).join(', ') + (outside.length > 5 ? `, and ${outside.length - 5} more` : '');
    throw new PreconditionError(`The working tree has uncommitted changes (${list}); commit or stash them first so every task can be undone.`);
  }
  return { isolation: 'branch', planPaths: dirty };
}
