import { readFile, writeFile } from 'node:fs/promises';
import type { RalphConfig } from './config.js';
import { buildClaudeArgs, killClaude, startClaude, type ClaudeChild, type ClaudeEvent, type ClaudeHandle } from './claude.js';
import { contextPaths, tasksPath } from './change.js';
import { EventLog, makeRunId, type Listener, type Run, type RunEvent, type RunEventBody, type RunMode, type RunStatus, type TaskStatus } from './events.js';
import { buildImplementPrompt, type ValidatorFailure } from './prompts.js';
import { parseTasks, restoreCheckboxes, setTaskDone, type Task } from './tasks-file.js';
import { defaultExec, runValidators, type ExecFn } from './validators.js';
import { createGit, defaultGitRunner, type Git, type GitRunner } from './git.js';
import { checkPreconditions, type IsolationPlan } from './isolation.js';
import { newSession, pendingSessionForBranch, saveSession, upsertTask, type ReviewSession } from './review.js';

export type SpawnClaudeFn = (args: string[], options: { cwd: string; onEvent: (event: ClaudeEvent) => void }) => ClaudeHandle;

export interface RunnerDeps {
  spawnClaude: SpawnClaudeFn;
  exec: ExecFn;
  now: () => number;
  kill: (child: ClaudeChild) => void;
  /** Runs git (branch isolation, review); never through a shell. */
  git: GitRunner;
}

export const defaultRunnerDeps: RunnerDeps = {
  spawnClaude: (args, { cwd, onEvent }) => startClaude({ args, cwd, onEvent }),
  exec: defaultExec,
  now: Date.now,
  kill: killClaude,
  git: defaultGitRunner,
};

export interface RunnerOptions {
  root: string;
  config: RalphConfig;
  change: string;
  taskIds: string[];
  mode: RunMode;
  /** From a review retry: added to the prompt on every attempt. */
  reviewerNote?: string;
  deps?: Partial<RunnerDeps>;
}

/** Extra fields a run adds to its run_finished event. */
export interface RunExtra {
  newChanges?: string[];
  /** Why a run failed without throwing (e.g. archive preconditions). */
  error?: string;
}

/** Strips characters that are special inside double quotes in sh or cmd.exe. */
export function safeCommitMessage(text: string): string {
  return text.replace(/["`$%!\\\r\n]/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Shared plumbing for every run kind: event log, Claude process tracking, stop handling.
 */
export abstract class BaseRun implements Run {
  readonly id: string;
  abstract readonly kind: Run['kind'];
  protected readonly log: EventLog;
  protected readonly deps: RunnerDeps;
  protected stopped = false;
  protected totalCostUsd = 0;
  private currentStatus: RunStatus = 'running';
  private started = false;
  private currentClaude: ClaudeHandle | undefined;
  private readonly abort = new AbortController();
  private resolveStop: (() => void) | undefined;
  private readonly stopSignal: Promise<'stopped'>;

  constructor(
    protected readonly root: string,
    protected readonly config: RalphConfig,
    deps: Partial<RunnerDeps> | undefined,
  ) {
    this.deps = { ...defaultRunnerDeps, ...deps };
    this.id = makeRunId(this.deps.now());
    this.log = new EventLog(root, this.id, this.deps.now);
    this.stopSignal = new Promise((resolve) => {
      this.resolveStop = () => resolve('stopped');
    });
  }

  get status(): RunStatus {
    return this.currentStatus;
  }

  get events(): readonly RunEvent[] {
    return this.log.events;
  }

  subscribe(fn: Listener, replayFrom?: number): () => void {
    return this.log.subscribe(fn, replayFrom);
  }

  protected emit(body: RunEventBody): void {
    this.log.emit(body);
  }

  protected get signal(): AbortSignal {
    return this.abort.signal;
  }

  stop(): void {
    if (this.stopped || this.currentStatus !== 'running') return;
    this.stopped = true;
    this.emit({ type: 'log', text: 'Stop requested.', stream: 'system' });
    const handle = this.currentClaude;
    if (handle) {
      try {
        this.deps.kill(handle.child);
      } catch {
        // best effort
      }
    }
    this.abort.abort();
    this.resolveStop?.();
  }

  async start(): Promise<RunStatus> {
    if (this.started) throw new Error('Run already started');
    this.started = true;
    let status: Exclude<RunStatus, 'running'>;
    let error: string | undefined;
    let extra: RunExtra = {};
    try {
      const result = await this.execute();
      status = this.stopped ? 'stopped' : result.status;
      extra = result.extra ?? {};
    } catch (err) {
      status = this.stopped ? 'stopped' : 'error';
      error = (err as Error).message;
      this.emit({ type: 'log', text: `Error: ${error}`, stream: 'system' });
    }
    this.currentStatus = status;
    this.emit({
      type: 'run_finished',
      status,
      totalCostUsd: round(this.totalCostUsd),
      ...extra,
      ...(error !== undefined ? { error } : {}),
    });
    return status;
  }

  protected abstract execute(): Promise<{ status: Exclude<RunStatus, 'running'>; extra?: RunExtra }>;

  /** Runs one Claude attempt. Returns undefined when the run was stopped meanwhile. */
  protected async runClaudeAttempt(
    args: string[],
    taskId: string | undefined,
    attempt: number,
  ): Promise<{ costUsd: number; exitCode: number | null; isError: boolean } | undefined> {
    const onEvent = (ev: ClaudeEvent): void => {
      if (ev.type === 'log') this.emit({ type: 'log', text: ev.text, stream: ev.stream, ...(taskId ? { taskId } : {}) });
      else if (ev.text && ev.isError) this.emit({ type: 'log', text: ev.text, stream: 'stderr', ...(taskId ? { taskId } : {}) });
    };
    const handle = this.deps.spawnClaude(args, { cwd: this.root, onEvent });
    this.currentClaude = handle;
    if (this.stopped) {
      // stop() raced with spawn: make sure this process dies too.
      this.deps.kill(handle.child);
    }
    try {
      const outcome = await Promise.race([handle.done, this.stopSignal]);
      if (outcome === 'stopped') {
        handle.done.catch(() => undefined);
        return undefined;
      }
      this.totalCostUsd += outcome.costUsd;
      this.emit({
        type: 'attempt_finished',
        ...(taskId ? { taskId } : {}),
        attempt,
        costUsd: round(outcome.costUsd),
        totalCostUsd: round(this.totalCostUsd),
        exitCode: outcome.exitCode,
        isError: outcome.isError,
      });
      return outcome;
    } finally {
      this.currentClaude = undefined;
    }
  }
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/** Implement run: the single-pass / loop state machine over tasks in `tasks.md`. */
export class ImplementRun extends BaseRun {
  readonly kind = 'implement' as const;
  private readonly taskStatus = new Map<string, TaskStatus>();
  private isolation: IsolationPlan = { isolation: 'none', planPaths: [] };
  private session: ReviewSession | undefined;
  /** Last commit known to be good on the run branch; failed work is reset to it. */
  private lastGood: string | undefined;

  constructor(private readonly options: RunnerOptions) {
    super(options.root, options.config, options.deps);
  }

  getTaskStatus(id: string): TaskStatus | undefined {
    return this.taskStatus.get(id);
  }

  /** The review session this run commits to (branch mode only). */
  get reviewSession(): ReviewSession | undefined {
    return this.session;
  }

  private get git(): Git {
    return createGit(this.root, this.deps.git);
  }

  private async readTasks(): Promise<string> {
    return readFile(tasksPath(this.root, this.options.change), 'utf8');
  }

  private async writeTasks(text: string): Promise<void> {
    await writeFile(tasksPath(this.root, this.options.change), text, 'utf8');
  }

  private async finishTask(task: Task, status: Exclude<TaskStatus, 'running'>, attempts: number, commit?: string): Promise<void> {
    if (status !== 'done') await this.rollback(task);
    this.taskStatus.set(task.id, status);
    this.emit({ type: 'task_finished', taskId: task.id, status, attempts, ...(commit ? { commit } : {}) });
  }

  /** Branch mode: discard everything since the last good commit (ignored files and .ralph/ are kept). */
  private async rollback(task: Task): Promise<void> {
    if (this.isolation.isolation !== 'branch' || !this.lastGood) return;
    await this.git.resetHard(this.lastGood);
    this.emit({
      type: 'log',
      text: `Rolled back changes from task ${task.id} (reset to ${this.lastGood.slice(0, 8)}).`,
      stream: 'system',
      taskId: task.id,
    });
  }

  /** Creates or continues the run branch and review session. */
  private async setUpBranch(change: string): Promise<void> {
    const git = this.git;
    const branch = await git.currentBranch();
    const existing = await pendingSessionForBranch(this.root, branch);
    if (existing) {
      this.session = existing;
    } else {
      this.session = newSession(this.id, branch ?? 'HEAD', await git.headCommit(), new Date(this.deps.now()));
      await git.createBranch(this.session.branch);
      await saveSession(this.root, this.session);
    }
    if (this.isolation.planPaths.length > 0) {
      await git.commitAll(`ralph: plan ${change}`, `Ralph-Session: ${this.session.id}`);
      this.emit({ type: 'log', text: `Committed the uncommitted plan files of ${change} to ${this.session.branch}.`, stream: 'system' });
    }
    this.lastGood = await git.headCommit();
  }

  protected async execute(): Promise<{ status: Exclude<RunStatus, 'running'> }> {
    const { change, taskIds, mode, reviewerNote } = this.options;
    const config = this.config;
    const started = {
      type: 'run_started' as const,
      kind: 'implement' as const,
      mode,
      change,
      taskIds,
      budgetUsd: config.runBudgetUsd,
      maxAttemptsPerTask: config.maxAttemptsPerTask,
    };

    try {
      this.isolation = await checkPreconditions(this.root, config, change, this.deps.git);
    } catch (err) {
      this.emit(started);
      throw err;
    }

    const selected = new Set(taskIds);
    const all = parseTasks(await this.readTasks());
    const queue = all.filter((t) => selected.has(t.id) && !t.done); // file order, open tasks only

    if (this.isolation.isolation === 'branch' && queue.length > 0) await this.setUpBranch(change);
    this.emit({
      ...started,
      isolation: this.isolation.isolation,
      ...(this.isolation.warning ? { warning: this.isolation.warning } : {}),
      ...(this.session ? { sessionId: this.session.id, branch: this.session.branch } : {}),
    });

    const unknown = taskIds.filter((id) => !all.some((t) => t.id === id));
    if (unknown.length > 0) this.emit({ type: 'log', text: `Unknown task ids ignored: ${unknown.join(', ')}`, stream: 'system' });
    for (const t of all) {
      if (selected.has(t.id) && t.done) this.emit({ type: 'log', text: `Skipping ${t.id}: already done.`, stream: 'system' });
    }
    const specPaths = await contextPaths(this.root, change);
    let anyFailed = false;

    for (const task of queue) {
      if (this.stopped) break;
      this.taskStatus.set(task.id, 'running');
      this.emit({ type: 'task_started', taskId: task.id, title: task.title });

      let attempt = 0;
      let previousFailure: ValidatorFailure[] | undefined;

      for (;;) {
        if (this.totalCostUsd >= config.runBudgetUsd) {
          this.emit({
            type: 'log',
            text: `Run budget of $${config.runBudgetUsd} reached ($${round(this.totalCostUsd)} spent).`,
            stream: 'system',
          });
          await this.finishTask(task, 'stopped', attempt);
          return { status: 'budget_exceeded' };
        }
        attempt += 1;
        this.emit({ type: 'attempt_started', taskId: task.id, attempt });

        const before = await this.readTasks();
        const prompt = buildImplementPrompt({
          change,
          task: { id: task.id, title: task.title, body: task.body },
          specPaths,
          validators: config.validators,
          ...(previousFailure ? { previousFailure } : {}),
          ...(reviewerNote ? { reviewerNote } : {}),
        });
        const args = buildClaudeArgs(prompt, config, config.runBudgetUsd - this.totalCostUsd);
        const outcome = await this.runClaudeAttempt(args, task.id, attempt);

        // Only the runner decides which boxes are ticked.
        const after = await this.readTasks();
        const restored = restoreCheckboxes(before, after);
        if (restored !== after) {
          await this.writeTasks(restored);
          this.emit({ type: 'log', text: 'Reverted checkbox edits made by Claude in tasks.md.', stream: 'system', taskId: task.id });
        }

        if (this.stopped || outcome === undefined) {
          await this.finishTask(task, 'stopped', attempt);
          return { status: 'stopped' };
        }

        const results = await runValidators(config.validators, {
          cwd: this.root,
          exec: this.deps.exec,
          now: this.deps.now,
          signal: this.signal,
          onResult: (r) => this.emit({ type: 'validator_result', ...r, taskId: task.id }),
        });
        if (this.stopped) {
          await this.finishTask(task, 'stopped', attempt);
          return { status: 'stopped' };
        }

        const failures = results.filter((r) => !r.passed);
        if (failures.length === 0) {
          await this.writeTasks(setTaskDone(await this.readTasks(), task.id, true));
          const commit = await this.commitPassedTask(task, change);
          await this.finishTask(task, 'done', attempt, commit);
          break;
        }

        if (mode === 'single') {
          anyFailed = true;
          await this.finishTask(task, 'failed', attempt);
          break;
        }

        if (attempt >= config.maxAttemptsPerTask) {
          await this.finishTask(task, 'blocked', attempt);
          this.emit({
            type: 'log',
            text: `Task ${task.id} is blocked after ${attempt} attempts; stopping the run.`,
            stream: 'system',
          });
          return { status: 'blocked' };
        }
        previousFailure = failures.map((f) => ({ id: f.id, command: f.command, output: f.output }));
      }
    }

    if (this.stopped) return { status: 'stopped' };
    return { status: anyFailed ? 'failed' : 'completed' };
  }

  /** Branch mode: one commit per passing task, recorded in the review session. */
  private async commitPassedTask(task: Task, change: string): Promise<string | undefined> {
    if (this.isolation.isolation !== 'branch' || !this.session) {
      await this.checkpoint(task);
      return undefined;
    }
    const commit = await this.git.commitTask(task.id, task.title, this.session.id);
    this.session = upsertTask(this.session, { taskId: task.id, title: task.title, change, commit });
    await saveSession(this.root, this.session);
    this.lastGood = commit;
    this.emit({
      type: 'log',
      text: `Committed ${task.id} as ${commit.slice(0, 8)} on ${this.session.branch}.`,
      stream: 'system',
      taskId: task.id,
    });
    return commit;
  }

  private async checkpoint(task: Task): Promise<void> {
    if (!this.config.checkpointCommits) return;
    const opts = { cwd: this.root, signal: this.signal };
    const inRepo = await this.deps.exec('git rev-parse --is-inside-work-tree', opts);
    if (inRepo.exitCode !== 0) {
      this.emit({ type: 'log', text: 'checkpointCommits is on but this is not a git repository; skipping commit.', stream: 'system' });
      return;
    }
    const add = await this.deps.exec('git add -A', opts);
    const message = safeCommitMessage(`ralph: ${task.id} ${task.title}`);
    const commit = add.exitCode === 0 ? await this.deps.exec(`git commit -m "${message}"`, opts) : add;
    this.emit({
      type: 'log',
      text: commit.exitCode === 0 ? `Checkpoint commit: ${message}` : `Checkpoint commit failed:\n${commit.output}`,
      stream: 'system',
      taskId: task.id,
    });
  }
}

export interface Runner {
  readonly id: string;
  start(): Promise<RunStatus>;
  stop(): void;
  subscribe(fn: Listener, replayFrom?: number): () => void;
}

export function createRunner(options: RunnerOptions): ImplementRun {
  return new ImplementRun(options);
}
