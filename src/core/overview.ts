import { readFile } from 'node:fs/promises';
import { loadConfig } from './config.js';
import { tasksPath } from './change.js';
import { createGit, type GitRunner } from './git.js';
import { readHistory, type RunSummary } from './history.js';
import { findPendingReview, type PendingReview } from './review.js';
import { parseTasks } from './tasks-file.js';
import { listChanges } from './workspace.js';
import { detectLanguage, type ProjectLanguage } from './language.js';

export interface GitOverview {
  branch?: string;
  detached: boolean;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  uncommitted: number;
  lastCommits: Array<{ hash: string; subject: string; author: string; date: string }>;
}

export interface Overview {
  root: string;
  git: GitOverview | null;
  changes: Array<{ name: string; done: number; total: number }>;
  pendingReview: PendingReview | null;
  recentRuns: RunSummary[];
  /** The effective project language (the Settings override, else detected). */
  language: ProjectLanguage;
}

/** A read-only snapshot of where the project stands. Never fetches, never writes. */
export async function buildOverview(root: string, options: { activeRunId?: string | undefined; gitRunner?: GitRunner } = {}): Promise<Overview> {
  const git = createGit(root, options.gitRunner);
  let gitInfo: GitOverview | null = null;
  if (await git.isRepo()) {
    const branch = await git.currentBranch();
    const upstream = branch ? ((await git.upstream()) ?? null) : null;
    const ab = upstream ? await git.aheadBehind(upstream).catch(() => null) : null;
    gitInfo = {
      detached: branch === undefined && (await git.hasCommits()),
      upstream,
      ahead: ab ? ab.ahead : null,
      behind: ab ? ab.behind : null,
      uncommitted: (await git.dirtyPaths()).length,
      lastCommits: await git.lastCommits(5),
      ...(branch ? { branch } : {}),
    };
  }

  const changes: Overview['changes'] = [];
  for (const name of await listChanges(root)) {
    try {
      const tasks = parseTasks(await readFile(tasksPath(root, name), 'utf8'));
      changes.push({ name, done: tasks.filter((t) => t.done).length, total: tasks.length });
    } catch {
      changes.push({ name, done: 0, total: 0 });
    }
  }

  let isolation: 'branch' | 'none' = 'branch';
  try {
    isolation = (await loadConfig(root)).isolation;
  } catch {
    // an invalid config is reported elsewhere; the overview still renders
  }
  const { pendingReview } = await findPendingReview(root, isolation, options.gitRunner);
  const { runs } = await readHistory(root, { activeRunId: options.activeRunId });

  let language: ProjectLanguage;
  try {
    language = (await loadConfig(root)).projectLanguage;
  } catch {
    language = detectLanguage(root).language;
  }
  return { root, git: gitInfo, changes, pendingReview, recentRuns: runs.slice(0, 5), language };
}
