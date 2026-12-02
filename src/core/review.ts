import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RunMode } from './events.js';
import { createGit, GitError, type FileStat, type GitRunner } from './git.js';
import { setTaskDone } from './tasks-file.js';

export type Decision = 'pending' | 'accepted' | 'rejected';
export type SessionStatus = 'pending' | 'merged' | 'discarded';

export interface ReviewTask {
  taskId: string;
  title: string;
  change: string;
  commit: string;
  decision: Decision;
  revertCommit?: string;
  /** The reviewer agent's last verdict for this task, if a reviewer ran. */
  review?: ReviewVerdict;
}

export interface ReviewFinding {
  severity: 'high' | 'medium' | 'low';
  file?: string;
  line?: number;
  message: string;
}

export interface ReviewVerdict {
  verdict: 'approve' | 'changes_requested' | 'inconclusive';
  summary: string;
  findings: ReviewFinding[];
}

export interface ReviewSession {
  id: string;
  branch: string;
  baseBranch: string;
  baseCommit: string;
  status: SessionStatus;
  createdAt: string;
  tasks: ReviewTask[];
}

/** A user-facing problem with a review action (maps to HTTP 400). */
export class ReviewError extends Error {
  override name = 'ReviewError';
}

/** Unknown session or task (maps to HTTP 404). */
export class ReviewNotFoundError extends Error {
  override name = 'ReviewNotFoundError';
}

export const SESSION_BRANCH_PREFIX = 'ralph/';

export function reviewsDir(root: string): string {
  return path.join(root, '.ralph', 'reviews');
}

function sessionFile(root: string, id: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new ReviewNotFoundError(`Review not found: ${id}`);
  return path.join(reviewsDir(root), `${id}.json`);
}

export function newSession(id: string, baseBranch: string, baseCommit: string, now: Date = new Date()): ReviewSession {
  return { id, branch: `${SESSION_BRANCH_PREFIX}${id}`, baseBranch, baseCommit, status: 'pending', createdAt: now.toISOString(), tasks: [] };
}

/** Writes atomically (temp file + rename) so a crash never leaves half a session. */
export async function saveSession(root: string, session: ReviewSession): Promise<void> {
  const file = sessionFile(root, session.id);
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(session, null, 2)}\n`, 'utf8');
  await rename(tmp, file);
}

export async function loadSession(root: string, id: string): Promise<ReviewSession> {
  try {
    return JSON.parse(await readFile(sessionFile(root, id), 'utf8')) as ReviewSession;
  } catch (err) {
    if (err instanceof ReviewNotFoundError || (err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new ReviewNotFoundError(`Review not found: ${id}`);
    }
    throw err;
  }
}

/** All sessions, newest first. Unreadable files are skipped. */
export async function loadSessions(root: string): Promise<ReviewSession[]> {
  let names: string[];
  try {
    names = (await readdir(reviewsDir(root))).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const sessions: ReviewSession[] = [];
  for (const name of names) {
    try {
      sessions.push(JSON.parse(await readFile(path.join(reviewsDir(root), name), 'utf8')) as ReviewSession);
    } catch {
      // ignore corrupt entries
    }
  }
  return sessions.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

export async function pendingSessionForBranch(root: string, branch: string | undefined): Promise<ReviewSession | undefined> {
  if (!branch?.startsWith(SESSION_BRANCH_PREFIX)) return undefined;
  return (await loadSessions(root)).find((s) => s.branch === branch && s.status === 'pending');
}

export type PendingReview = Pick<ReviewSession, 'id' | 'branch' | 'baseBranch'>;

/**
 * Effective isolation and the review the user is most likely working on: the session of the
 * current branch, else the newest pending one. Read-only.
 */
export async function findPendingReview(
  root: string,
  configured: 'branch' | 'none',
  gitRunner?: GitRunner,
): Promise<{ isolation: 'branch' | 'none'; pendingReview: PendingReview | null }> {
  const git = createGit(root, gitRunner);
  if (configured === 'none' || !(await git.isRepo())) return { isolation: 'none', pendingReview: null };
  const current = await git.currentBranch();
  const session = (await pendingSessionForBranch(root, current)) ?? (await loadSessions(root)).find((s) => s.status === 'pending');
  return { isolation: 'branch', pendingReview: session ? { id: session.id, branch: session.branch, baseBranch: session.baseBranch } : null };
}

/** Adds a task commit, or replaces a retried task's entry (decision back to pending). */
export function upsertTask(session: ReviewSession, entry: { taskId: string; title: string; change: string; commit: string }): ReviewSession {
  const task: ReviewTask = { ...entry, decision: 'pending' };
  const index = session.tasks.findIndex((t) => t.taskId === entry.taskId && t.change === entry.change);
  const tasks = [...session.tasks];
  if (index >= 0) tasks[index] = task;
  else tasks.push(task);
  return { ...session, tasks };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function findTask(session: ReviewSession, taskId: string): ReviewTask {
  const task = session.tasks.find((t) => t.taskId === taskId);
  if (!task) throw new ReviewNotFoundError(`Task ${taskId} is not in review ${session.id}`);
  return task;
}

function assertPending(session: ReviewSession): void {
  if (session.status !== 'pending') throw new ReviewError(`Review ${session.id} is already ${session.status}`);
}

function withTask(session: ReviewSession, taskId: string, patch: Partial<ReviewTask>): ReviewSession {
  return { ...session, tasks: session.tasks.map((t) => (t.taskId === taskId ? { ...t, ...patch } : t)) };
}

export interface ReviewContext {
  root: string;
  gitRunner?: GitRunner;
}

export interface TaskWithFiles extends ReviewTask {
  files: FileStat[];
}

export async function sessionWithFiles(ctx: ReviewContext, session: ReviewSession): Promise<ReviewSession & { tasks: TaskWithFiles[] }> {
  const git = createGit(ctx.root, ctx.gitRunner);
  const tasks: TaskWithFiles[] = [];
  for (const t of session.tasks) {
    let files: FileStat[];
    try {
      files = await git.numstat(t.commit);
    } catch {
      files = []; // commit no longer reachable (e.g. branch deleted after merge)
    }
    tasks.push({ ...t, files });
  }
  return { ...session, tasks };
}

export async function taskDiff(ctx: ReviewContext, session: ReviewSession, taskId: string): Promise<string> {
  return createGit(ctx.root, ctx.gitRunner).diff(findTask(session, taskId).commit);
}

export async function acceptTask(ctx: ReviewContext, sessionId: string, taskId: string): Promise<ReviewSession> {
  const session = await loadSession(ctx.root, sessionId);
  assertPending(session);
  const task = findTask(session, taskId);
  if (task.decision === 'rejected') throw new ReviewError(`Task ${taskId} was rejected (reverted); retry it instead`);
  const next = withTask(session, taskId, { decision: 'accepted' });
  await saveSession(ctx.root, next);
  return next;
}

/** Reverts the task's commit on the run branch. A conflict leaves everything unchanged. */
export async function rejectTask(ctx: ReviewContext, sessionId: string, taskId: string): Promise<ReviewSession> {
  const session = await loadSession(ctx.root, sessionId);
  assertPending(session);
  const task = findTask(session, taskId);
  if (task.decision === 'rejected') return session;
  const git = createGit(ctx.root, ctx.gitRunner);
  if ((await git.currentBranch()) !== session.branch) {
    throw new ReviewError(`Check out ${session.branch} before rejecting tasks`);
  }
  const dirty = await git.dirtyPaths();
  if (dirty.length > 0) throw new ReviewError(`The working tree has uncommitted changes (${dirty.slice(0, 3).join(', ')}); commit or stash them first`);
  let revertCommit: string;
  try {
    // Neighbouring tasks tick adjacent lines of tasks.md, so a revert often conflicts there alone.
    // Resolve that case by keeping the current file and un-ticking this task.
    revertCommit = await git.revert(task.commit, {
      path: `openspec/changes/${task.change}/tasks.md`,
      fix: (ours) => setTaskDone(ours, taskId, false),
    });
  } catch (err) {
    if (err instanceof GitError) err.message = `Cannot reject task ${taskId}: ${err.message}. Reject the later tasks that build on it first.`;
    throw err;
  }
  const next = withTask(session, taskId, { decision: 'rejected', revertCommit });
  await saveSession(ctx.root, next);
  return next;
}

export interface RetryPlan {
  session: ReviewSession;
  change: string;
  taskIds: string[];
  mode: RunMode;
  reviewerNote: string;
}

/** Rejects the task (if needed) and returns what the caller should run next on the same branch. */
export async function prepareRetry(ctx: ReviewContext, sessionId: string, taskId: string, note: string, mode: RunMode): Promise<RetryPlan> {
  const before = await loadSession(ctx.root, sessionId);
  assertPending(before);
  const task = findTask(before, taskId);
  const session = await rejectTask(ctx, sessionId, taskId);
  return { session, change: task.change, taskIds: [taskId], mode, reviewerNote: note };
}

export async function mergeSession(ctx: ReviewContext, sessionId: string): Promise<ReviewSession> {
  const session = await loadSession(ctx.root, sessionId);
  assertPending(session);
  const undecided = session.tasks.filter((t) => t.decision === 'pending').map((t) => t.taskId);
  if (undecided.length > 0) throw new ReviewError(`Accept or reject every task before merging (still pending: ${undecided.join(', ')})`);
  const git = createGit(ctx.root, ctx.gitRunner);
  const dirty = await git.dirtyPaths();
  if (dirty.length > 0) throw new ReviewError(`The working tree has uncommitted changes (${dirty.slice(0, 3).join(', ')}); commit or stash them first`);

  const changes = [...new Set(session.tasks.map((t) => t.change))].join(', ');
  await git.checkout(session.baseBranch);
  try {
    await git.merge(session.branch, `ralph: merge ${session.id} (${changes || 'no tasks'})`);
  } catch (err) {
    await git.checkout(session.branch).catch(() => undefined);
    throw err;
  }
  await git.deleteBranch(session.branch);
  const next: ReviewSession = { ...session, status: 'merged' };
  await saveSession(ctx.root, next);
  return next;
}

export async function discardSession(ctx: ReviewContext, sessionId: string): Promise<ReviewSession> {
  const session = await loadSession(ctx.root, sessionId);
  assertPending(session);
  const git = createGit(ctx.root, ctx.gitRunner);
  if ((await git.currentBranch()) === session.branch) {
    const dirty = await git.dirtyPaths();
    if (dirty.length > 0) throw new ReviewError(`The working tree has uncommitted changes (${dirty.slice(0, 3).join(', ')}); commit or stash them first`);
  }
  await git.checkout(session.baseBranch);
  if (await git.branchExists(session.branch)) await git.deleteBranch(session.branch);
  const next: ReviewSession = { ...session, status: 'discarded' };
  await saveSession(ctx.root, next);
  return next;
}
