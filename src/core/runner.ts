import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig, type RalphConfig } from './config.js';
import {
  applySnapshot,
  logLength,
  snapshotConfig,
  tasksHashOf,
  trimFailures,
  writeRunState,
  type FinalTaskStatus,
  type RunState,
  type RunStateStatus,
} from './run-state.js';
import { buildClaudeArgs, killClaude, startClaude, type ClaudeChild, type ClaudeEvent, type ClaudeHandle, type ClaudeResult } from './claude.js';
import { contextPaths, tasksPath } from './change.js';
import { EventLog, makeRunId, type Listener, type Run, type RunEvent, type RunEventBody, type RunMode, type RunStatus, type TaskStatus } from './events.js';
import { buildConflictPrompt, buildImplementPrompt, type ValidatorFailure } from './prompts.js';
import { dependencyProblems, failedDependency, nextEligible } from './scheduler.js';
import { parseTasks, restoreCheckboxes, setTaskDone, type Task } from './tasks-file.js';
import { defaultExec, runValidators, type ExecFn } from './validators.js';
import { createGit, defaultGitRunner, GitConflictError, type Git, type GitRunner } from './git.js';
import { applyWorktreeSetup, createTaskWorktree, removeRunWorktrees, removeTaskWorktree } from './worktree.js';
import { checkPreconditions, type IsolationPlan } from './isolation.js';
import { loadSession, newSession, pendingSessionForBranch, saveSession, upsertTask, type ReviewSession, type ReviewVerdict } from './review.js';
import { blocks, buildReviewerArgs, buildReviewerPrompt, formatFindings, parseVerdict } from './reviewer.js';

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
  /** Overrides config.model for this run only. */
  model?: string;
  /** 1 (default) runs tasks one by one; 2-4 run that many tasks at once in git worktrees. */
  agents?: number;
  /** Run-only instructions added to every implement prompt of this run (never written to tasks.md). */
  extraInstructions?: string;
  deps?: Partial<RunnerDeps>;
}

/** Where one task works: the repo itself (sequential) or its own worktree (parallel). */
interface TaskEnv {
  cwd: string;
  git: Git;
  /** Commit the reviewer diffs against. */
  diffBase: () => string | undefined;
  /** Makes passed work permanent; 'conflict' when it cannot land on the run branch. */
  /** Makes passed work permanent; on a landing conflict returns the task's own commit for resolution. */
  land: (verdict?: ReviewVerdict) => Promise<{ commit?: string } | { conflict: string }>;
  dispose: () => Promise<void>;
  /** Sequential: an unsuccessful task resets the repo to the last good commit. */
  rollbackOnFailure: boolean;
}

interface TaskCtx {
  change: string;
  specPaths: string[];
  model: string | undefined;
  mode: RunMode;
  budgetShare: (remaining: number) => number;
}

interface TaskResult {
  status: Exclude<TaskStatus, 'running'>;
  budget?: boolean;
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
  /** Set by pause(): the run ends `paused` at the next attempt or task boundary. */
  protected pauseRequested = false;
  protected totalCostUsd = 0;
  private currentStatus: RunStatus = 'running';
  private started = false;
  private readonly liveClaude = new Set<ClaudeHandle>();
  private readonly abort = new AbortController();
  private resolveStop: (() => void) | undefined;
  private readonly stopSignal: Promise<'stopped'>;

  constructor(
    protected readonly root: string,
    protected readonly config: RalphConfig,
    deps: Partial<RunnerDeps> | undefined,
    /** A resumed run keeps its id, appends to its log and continues its spent budget. */
    resume?: { id: string; totalCostUsd: number },
  ) {
    this.deps = { ...defaultRunnerDeps, ...deps };
    this.id = resume?.id ?? makeRunId(this.deps.now());
    this.log = new EventLog(root, this.id, this.deps.now, resume ? logLength(root, resume.id) : 0);
    if (resume) this.totalCostUsd = resume.totalCostUsd;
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
    this.pauseRequested = false; // Stop wins over a pending pause
    this.emit({ type: 'log', text: 'Stop requested.', stream: 'system' });
    this.killAll();
  }

  /** Kills every live Claude process and aborts running validators. */
  protected killAll(): void {
    this.stopped = true;
    for (const handle of this.liveClaude) {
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
      status = this.stopped && !this.pauseRequested ? 'stopped' : result.status;
      if (status === 'stopped' && this.pauseRequested) status = 'paused';
      extra = result.extra ?? {};
    } catch (err) {
      status = this.stopped && !this.pauseRequested ? 'stopped' : 'error';
      error = (err as Error).message;
      this.emit({ type: 'log', text: `Error: ${error}`, stream: 'system' });
    }
    this.currentStatus = status;
    this.onEnd(status);
    if (status === 'paused') {
      this.emit({ type: 'run_paused', status: 'paused', totalCostUsd: round(this.totalCostUsd) });
      return status;
    }
    this.emit({
      type: 'run_finished',
      status: status === 'interrupted' ? 'stopped' : status,
      totalCostUsd: round(this.totalCostUsd),
      ...extra,
      ...(error !== undefined ? { error } : {}),
    });
    return status;
  }

  /** Called with the final status just before the last event is emitted. */
  protected onEnd(_status: Exclude<RunStatus, 'running'>): void {
    // implement runs save their state here
  }

  protected abstract execute(): Promise<{ status: Exclude<RunStatus, 'running'>; extra?: RunExtra }>;

  /** Runs one Claude attempt. Returns undefined when the run was stopped meanwhile. */
  protected async runClaudeAttempt(
    args: string[],
    taskId: string | undefined,
    attempt: number,
    options: { role?: 'implementer' | 'reviewer'; cwd?: string } = {},
  ): Promise<ClaudeResult | undefined> {
    const reviewer = options.role === 'reviewer';
    const onEvent = (ev: ClaudeEvent): void => {
      if (ev.type === 'log') this.emit({ type: 'log', text: reviewer ? `[reviewer] ${ev.text}` : ev.text, stream: ev.stream, ...(taskId ? { taskId } : {}) });
      else if (ev.text && ev.isError) this.emit({ type: 'log', text: ev.text, stream: 'stderr', ...(taskId ? { taskId } : {}) });
    };
    const handle = this.deps.spawnClaude(args, { cwd: options.cwd ?? this.root, onEvent });
    this.liveClaude.add(handle);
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
      if (reviewer) return outcome; // reported through review_result instead
      const model = modelOfArgs(args);
      this.emit({
        type: 'attempt_finished',
        ...(taskId ? { taskId } : {}),
        attempt,
        costUsd: round(outcome.costUsd),
        totalCostUsd: round(this.totalCostUsd),
        exitCode: outcome.exitCode,
        isError: outcome.isError,
        ...(model ? { model } : {}),
        ...outcome.usage,
      });
      return outcome;
    } finally {
      this.liveClaude.delete(handle);
    }
  }
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/**
 * The implement prompt for one attempt. The runner and the "View prompt" preview both build it
 * here, so the preview is byte-for-byte what Claude receives on attempt 1.
 */
export function implementPromptFor(input: {
  config: Pick<RalphConfig, 'validators' | 'projectLanguage'>;
  change: string;
  task: Pick<Task, 'id' | 'title' | 'body'>;
  specPaths: string[];
  extraInstructions?: string;
  previousFailure?: ValidatorFailure[];
  reviewerNote?: string;
  reviewerFindings?: string;
}): string {
  const { config, change, task, specPaths, extraInstructions, previousFailure, reviewerNote, reviewerFindings } = input;
  return buildImplementPrompt({
    change,
    task: { id: task.id, title: task.title, body: task.body },
    specPaths,
    validators: config.validators,
    language: config.projectLanguage,
    ...(extraInstructions ? { extraInstructions } : {}),
    ...(previousFailure ? { previousFailure } : {}),
    ...(reviewerNote ? { reviewerNote } : {}),
    ...(reviewerFindings ? { reviewerFindings } : {}),
  });
}

/** The value of `--model` in Claude args, if any. */
export function modelOfArgs(args: readonly string[]): string | undefined {
  const i = args.indexOf('--model');
  return i >= 0 ? args[i + 1] : undefined;
}

/** Implement run: the single-pass / loop state machine over tasks in `tasks.md`. */
export class ImplementRun extends BaseRun {
  readonly kind = 'implement' as const;
  private readonly taskStatus = new Map<string, TaskStatus>();
  private isolation: IsolationPlan = { isolation: 'none', planPaths: [] };
  private session: ReviewSession | undefined;
  /** Last commit known to be good on the run branch; failed work is reset to it. */
  private lastGood: string | undefined;
  private reviewerWarned = false;
  /** Counted attempts, landing conflicts and last failures per task (saved for resume). */
  private readonly attemptsUsed = new Map<string, number>();
  private readonly conflictsUsed = new Map<string, number>();
  private readonly lastFailures = new Map<string, ValidatorFailure[]>();
  private readonly createdAt: string;

  constructor(
    private readonly options: RunnerOptions,
    private readonly resumeState?: RunState,
  ) {
    super(options.root, options.config, options.deps, resumeState ? { id: resumeState.runId, totalCostUsd: resumeState.totalCostUsd } : undefined);
    this.createdAt = resumeState?.createdAt ?? new Date(this.deps.now()).toISOString();
    if (resumeState) {
      for (const [id, n] of Object.entries(resumeState.attempts)) this.attemptsUsed.set(id, n);
      for (const [id, n] of Object.entries(resumeState.conflicts)) this.conflictsUsed.set(id, n);
      for (const [id, f] of Object.entries(resumeState.lastFailure ?? {})) this.lastFailures.set(id, f);
      for (const [id, s] of Object.entries(resumeState.taskStatus)) this.taskStatus.set(id, s);
    }
  }

  getTaskStatus(id: string): TaskStatus | undefined {
    return this.taskStatus.get(id);
  }

  /**
   * Pauses the run. Graceful (default): the attempt in flight finishes, nothing new starts.
   * `now`: kills the Claude processes; the killed attempt is not counted.
   */
  pause(now = false): void {
    if (this.status !== 'running' || (this.stopped && !this.pauseRequested)) return;
    if (!this.pauseRequested) {
      this.pauseRequested = true;
      if (!now) this.emit({ type: 'log', text: 'Pause requested: pausing after the current attempt.', stream: 'system' });
    }
    if (now && !this.stopped) {
      this.emit({ type: 'log', text: 'Pausing now: the current attempt is discarded and not counted.', stream: 'system' });
      this.killAll();
    }
  }

  protected override emit(body: RunEventBody): void {
    super.emit(body);
    if (body.type === 'run_started' || body.type === 'run_resumed' || body.type === 'attempt_finished' || body.type === 'task_finished') {
      this.saveState('running');
    }
  }

  protected override onEnd(status: Exclude<RunStatus, 'running'>): void {
    this.saveState(status === 'paused' ? 'paused' : 'finished');
  }

  private saveState(status: RunStateStatus): void {
    const o = this.options;
    const taskStatus: Record<string, FinalTaskStatus> = {};
    for (const [id, s] of this.taskStatus) if (s !== 'running' && s !== 'stopped') taskStatus[id] = s;
    const state: RunState = {
      runId: this.id,
      kind: 'implement',
      status,
      change: o.change,
      taskIds: o.taskIds,
      mode: o.mode,
      ...((o.model ?? this.config.model) ? { model: o.model ?? this.config.model } : {}),
      agents: o.agents ?? 1,
      ...(o.reviewerNote ? { reviewerNote: o.reviewerNote } : {}),
      ...(o.extraInstructions ? { extraInstructions: o.extraInstructions } : {}),
      configSnapshot: snapshotConfig(this.config),
      totalCostUsd: round(this.totalCostUsd),
      taskStatus,
      attempts: Object.fromEntries(this.attemptsUsed),
      conflicts: Object.fromEntries(this.conflictsUsed),
      ...(this.lastFailures.size > 0 ? { lastFailure: Object.fromEntries(this.lastFailures) } : {}),
      ...(this.session ? { sessionId: this.session.id, branch: this.session.branch, baseBranch: this.session.baseBranch } : {}),
      ...(this.lastGood ? { lastGoodCommit: this.lastGood } : {}),
      tasksHash: tasksHashOf(this.root, o.change),
      createdAt: this.createdAt,
      updatedAt: new Date(this.deps.now()).toISOString(),
    };
    try {
      writeRunState(this.root, state);
    } catch (err) {
      super.emit({ type: 'log', text: `Could not save run state: ${(err as Error).message}`, stream: 'stderr' });
    }
  }

  /** The review session this run commits to (branch mode only). */
  get reviewSession(): ReviewSession | undefined {
    return this.session;
  }

  private get git(): Git {
    return createGit(this.root, this.deps.git);
  }

  private tasksFile(cwd: string = this.root): string {
    return tasksPath(cwd, this.options.change);
  }

  private async readTasks(cwd: string = this.root): Promise<string> {
    return readFile(this.tasksFile(cwd), 'utf8');
  }

  private async writeTasks(text: string, cwd: string = this.root): Promise<void> {
    await writeFile(this.tasksFile(cwd), text, 'utf8');
  }

  private async finishTask(
    task: Task,
    status: Exclude<TaskStatus, 'running'>,
    attempts: number,
    commit?: string,
    rollback = true,
    conflicts = 0,
  ): Promise<void> {
    if (status !== 'done' && rollback) await this.rollback(task);
    if (status !== 'stopped') {
      if (attempts > 0) this.attemptsUsed.set(task.id, attempts);
      if (status === 'done') this.lastFailures.delete(task.id);
    }
    if (conflicts > 0) this.conflictsUsed.set(task.id, conflicts);
    this.taskStatus.set(task.id, status);
    this.emit({ type: 'task_finished', taskId: task.id, status, attempts, ...(commit ? { commit } : {}), ...(conflicts > 0 ? { conflicts } : {}) });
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
  /** Returns a line to log once run_started is out (so a run's log always starts with run_started). */
  private async setUpBranch(change: string): Promise<string | undefined> {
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
    let note: string | undefined;
    if (this.isolation.planPaths.length > 0) {
      await git.commitAll(`ralph: plan ${change}`, `Ralph-Session: ${this.session.id}`);
      note = `Committed the uncommitted plan files of ${change} to ${this.session.branch}.`;
    }
    this.lastGood = await git.headCommit();
    return note;
  }

  /** Sequential runs work in the repo itself. */
  private sequentialEnv(task: Task, change: string): TaskEnv {
    return {
      cwd: this.root,
      git: this.git,
      diffBase: () => this.lastGood,
      rollbackOnFailure: true,
      land: async (verdict) => {
        await this.writeTasks(setTaskDone(await this.readTasks(), task.id, true));
        const commit = await this.commitPassedTask(task, change, verdict);
        return commit ? { commit } : {};
      },
      dispose: async () => undefined,
    };
  }

  /** Parallel runs: each task works in its own worktree and lands by cherry-pick onto the run branch. */
  private async parallelEnv(task: Task, change: string): Promise<TaskEnv> {
    // Worktree creation writes to the main repo's .git, so it shares the repo lock with landing.
    const { head, wt } = await this.withLandingLock(async () => {
      const at = await this.git.headCommit();
      const created = await createTaskWorktree({
        root: this.root,
        runId: this.id,
        taskId: task.id,
        commit: at,
        setup: 'none',
        exec: this.deps.exec,
        gitRunner: this.deps.git,
      });
      return { head: at, wt: created };
    });
    // The (possibly slow) setup runs outside the lock, in the worktree only.
    const setupNote = await applyWorktreeSetup(this.root, wt, this.config.worktreeSetup, this.deps.exec, this.deps.git, this.config.projectLanguage);
    if (setupNote) this.emit({ type: 'log', text: setupNote, stream: 'system', taskId: task.id });
    this.emit({ type: 'log', text: `Agent for ${task.id} works in ${wt.dir} (at ${head.slice(0, 8)}).`, stream: 'system', taskId: task.id });
    const wtGit = createGit(wt.cwd, this.deps.git, { exclude: wt.exclude });
    return {
      cwd: wt.cwd,
      git: wtGit,
      diffBase: () => wt.base,
      rollbackOnFailure: false,
      land: (verdict) =>
        this.withLandingLock(async () => {
          // Ticks are added on the run branch below; keeping tasks.md out of the worktree commit avoids checkbox conflicts.
          await wtGit.restoreFile(path.relative(wt.cwd, this.tasksFile(wt.cwd)).split(path.sep).join('/'));
          const wtCommit = await wtGit.commitTask(task.id, task.title, this.session!.id);
          try {
            await this.git.cherryPick(wtCommit);
          } catch (err) {
            if (err instanceof GitConflictError) return { conflict: wtCommit };
            throw err;
          }
          await this.writeTasks(setTaskDone(await this.readTasks(), task.id, true));
          const commit = await this.git.amendAll();
          await this.recordCommit(task, change, commit, verdict);
          return { commit };
        }),
      dispose: () => this.withLandingLock(() => removeTaskWorktree(this.root, wt.dir, this.deps.git)),
    };
  }

  private landingChain: Promise<unknown> = Promise.resolve();

  /** Only one task writes to the main repo at a time (worktree add/remove, cherry-pick, amend). */
  private withLandingLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.landingChain.then(fn);
    this.landingChain = next.catch(() => undefined);
    return next;
  }

  /** The attempt loop for one task, in whatever environment (repo or worktree) it is given. */
  private async runTask(task: Task, ctx: TaskCtx, makeEnv: () => Promise<TaskEnv>): Promise<TaskResult> {
    const { change, specPaths, model, mode, budgetShare } = ctx;
    const config = this.config;
    const reviewerNote = this.options.reviewerNote;
    this.taskStatus.set(task.id, 'running');
    this.emit({ type: 'task_started', taskId: task.id, title: task.title });

    let env: TaskEnv;
    try {
      env = await makeEnv();
    } catch (err) {
      this.emit({ type: 'log', text: (err as Error).message, stream: 'stderr', taskId: task.id });
      await this.finishTask(task, 'failed', 0, undefined, false);
      return { status: 'failed' };
    }

    // A resumed task continues its attempt count and gets its last failure as feedback.
    let attempt = this.attemptsUsed.get(task.id) ?? 0;
    let conflicts = this.conflictsUsed.get(task.id) ?? 0;
    let previousFailure: ValidatorFailure[] | undefined = this.lastFailures.get(task.id);
    let reviewerFindings: string | undefined;
    /** Set while the next Claude call resolves a landing conflict; that call is not an attempt unless it fails. */
    let resolving: { files: string[] } | undefined;
    const end = async (status: Exclude<TaskStatus, 'running'>, commit?: string): Promise<TaskResult> => {
      await this.finishTask(task, status, attempt, commit, env.rollbackOnFailure, conflicts);
      await env.dispose().catch(() => undefined);
      return { status };
    };

    try {
      for (;;) {
        // Pause boundary: no new attempt starts; the task is rolled back and resumes later.
        if (this.pauseRequested) return await end('stopped');
        if (this.totalCostUsd >= config.runBudgetUsd) {
          this.emit({ type: 'log', text: `Run budget of $${config.runBudgetUsd} reached ($${round(this.totalCostUsd)} spent).`, stream: 'system' });
          await end('stopped');
          return { status: 'stopped', budget: true };
        }
        const resolution = resolving;
        resolving = undefined;
        if (!resolution) attempt += 1;
        this.emit({ type: 'attempt_started', taskId: task.id, attempt: Math.max(attempt, 1) });

        const before = await this.readTasks(env.cwd);
        const prompt = resolution
          ? buildConflictPrompt({ change, task: { id: task.id, title: task.title, body: task.body }, files: resolution.files, specPaths, validators: config.validators })
          : implementPromptFor({
              config,
              change,
              task,
              specPaths,
              ...(this.options.extraInstructions ? { extraInstructions: this.options.extraInstructions } : {}),
              ...(previousFailure ? { previousFailure } : {}),
              ...(reviewerNote ? { reviewerNote } : {}),
              ...(reviewerFindings ? { reviewerFindings } : {}),
            });
        const cleanReapply = resolution !== undefined && resolution.files.length === 0;
        const args = buildClaudeArgs(
          prompt,
          { allowedTools: config.allowedTools, ...(config.loadMcpServers ? {} : { noMcp: true }), ...(model ? { model } : {}) },
          budgetShare(config.runBudgetUsd - this.totalCostUsd),
        );
        // Counted when it starts (so the state saved at attempt_finished includes it), uncounted if Pause now kills it.
        if (!resolution) this.attemptsUsed.set(task.id, attempt);
        const outcome = cleanReapply ? { exitCode: 0, costUsd: 0, isError: false } : await this.runClaudeAttempt(args, task.id, Math.max(attempt, 1), { cwd: env.cwd });
        if (outcome === undefined && !resolution) {
          if (attempt > 1) this.attemptsUsed.set(task.id, attempt - 1);
          else this.attemptsUsed.delete(task.id);
        }

        // Only the runner decides which boxes are ticked.
        const after = await this.readTasks(env.cwd);
        const restored = restoreCheckboxes(before, after);
        if (restored !== after) {
          await this.writeTasks(restored, env.cwd);
          this.emit({ type: 'log', text: 'Reverted checkbox edits made by Claude in tasks.md.', stream: 'system', taskId: task.id });
        }
        if (this.stopped || outcome === undefined) return await end('stopped');

        // A resolution that leaves conflict markers behind must never be validated or landed.
        let failures: ValidatorFailure[] = [];
        if (resolution && resolution.files.length > 0) {
          const marked = await env.git.filesWithConflictMarkers(resolution.files);
          if (marked.length > 0) {
            failures = [{ id: 'conflict-markers', output: `Conflict markers (<<<<<<<, =======, >>>>>>>) are still present in: ${marked.join(', ')}` }];
          }
        }

        let verdict: ReviewVerdict | undefined;
        let reviewBlocked = false;
        if (failures.length === 0) {
          const results = await runValidators(config.validators, {
            cwd: env.cwd,
            exec: this.deps.exec,
            now: this.deps.now,
            signal: this.signal,
            failFast: config.failFastValidators,
            timeoutMs: config.validatorTimeoutMs,
            onResult: (r) => this.emit({ type: 'validator_result', ...r, taskId: task.id }),
          });
          if (this.stopped) return await end('stopped');
          failures = results.filter((r) => !r.passed).map((f) => ({ id: f.id, command: f.command, output: f.output }));

          if (failures.length === 0 && config.reviewer !== 'off') {
            const gate = await this.runReviewer(task, change, Math.max(attempt, 1), specPaths, model, env, budgetShare);
            if (gate === 'stopped') return await end('stopped');
            if (gate === 'budget') {
              this.emit({ type: 'log', text: `Run budget of $${config.runBudgetUsd} reached before the review ($${round(this.totalCostUsd)} spent).`, stream: 'system' });
              await end('stopped');
              return { status: 'stopped', budget: true };
            }
            if (gate !== 'skipped') {
              verdict = gate;
              reviewBlocked = config.reviewer === 'blocking' && blocks(gate);
            }
          }
        }

        if (failures.length === 0 && !reviewBlocked) {
          const landed = await env.land(verdict);
          if (!('conflict' in landed)) return await end('done', landed.commit);

          // A landing conflict is contention, not the task's fault: it uses the conflict budget, not attempts.
          conflicts += 1;
          this.conflictsUsed.set(task.id, conflicts);
          this.emit({ type: 'log', text: `Task ${task.id} conflicts with tasks that landed meanwhile.`, stream: 'system', taskId: task.id });
          if (conflicts > config.maxConflictRetries) return await end('conflict');
          await env.dispose().catch(() => undefined);
          try {
            env = await makeEnv();
            const files = await env.git.cherryPickNoCommit(landed.conflict);
            this.emit({ type: 'conflict_retry', taskId: task.id, retry: conflicts, max: config.maxConflictRetries, files });
            // With no conflicted files the old work applied cleanly on the newer code: re-validate without Claude.
            resolving = { files };
          } catch (err) {
            this.emit({ type: 'log', text: (err as Error).message, stream: 'stderr', taskId: task.id });
            await this.finishTask(task, 'conflict', attempt, undefined, false, conflicts);
            return { status: 'conflict' };
          }
          previousFailure = undefined;
          reviewerFindings = undefined;
          continue;
        }

        // A failed resolution becomes a regular failed attempt.
        if (resolution) attempt += 1;
        this.attemptsUsed.set(task.id, attempt);
        if (failures.length > 0) this.lastFailures.set(task.id, trimFailures(failures));
        if (mode === 'single') return await end('failed');
        if (attempt >= config.maxAttemptsPerTask) return await this.blockTask(task, attempt, end);
        previousFailure = failures;
        reviewerFindings = reviewBlocked && verdict ? formatFindings(verdict) : undefined;
      }
    } catch (err) {
      await env.dispose().catch(() => undefined);
      throw err;
    }
  }

  private async blockTask(task: Task, attempt: number, end: (s: Exclude<TaskStatus, 'running'>) => Promise<TaskResult>): Promise<TaskResult> {
    const result = await end('blocked');
    this.emit({ type: 'log', text: `Task ${task.id} is blocked after ${attempt} attempts; stopping the run.`, stream: 'system' });
    return result;
  }

  protected async execute(): Promise<{ status: Exclude<RunStatus, 'running'> }> {
    const { change, taskIds, mode } = this.options;
    const config = this.config;
    const model = this.options.model ?? config.model;
    const agents = this.options.agents ?? 1;
    const started = {
      type: 'run_started' as const,
      kind: 'implement' as const,
      mode,
      change,
      taskIds,
      budgetUsd: config.runBudgetUsd,
      maxAttemptsPerTask: config.maxAttemptsPerTask,
      ...(model ? { model } : {}),
      agents,
    };

    const selected = new Set(taskIds);
    const resume = this.resumeState;
    let all: Task[];
    let queue: Task[];
    if (resume) {
      // Resume: the run branch, session and last good commit come from the saved state (checkResume verified them).
      this.isolation = { isolation: resume.branch ? 'branch' : 'none', planPaths: [] };
      if (resume.sessionId) this.session = await loadSession(this.root, resume.sessionId);
      this.lastGood = resume.lastGoodCommit;
      all = parseTasks(await this.readTasks());
      queue = all.filter((t) => selected.has(t.id) && !t.done && resume.taskStatus[t.id] === undefined);
      this.emit({
        type: 'run_resumed',
        status: 'running',
        change,
        taskIds,
        mode,
        agents,
        budgetUsd: config.runBudgetUsd,
        totalCostUsd: round(this.totalCostUsd),
        maxAttemptsPerTask: config.maxAttemptsPerTask,
        ...(model ? { model } : {}),
        ...(this.session ? { sessionId: this.session.id, branch: this.session.branch } : {}),
      });
      this.emit({ type: 'log', text: `Resuming: ${queue.length} unfinished task(s), $${round(config.runBudgetUsd - this.totalCostUsd)} of the budget left.`, stream: 'system' });
    } else {
      try {
        this.isolation = await checkPreconditions(this.root, config, change, this.deps.git);
        if (agents > 1 && this.isolation.isolation !== 'branch') {
          throw new Error('Parallel agents need branch isolation: use a git repository with at least one commit and keep "isolation": "branch".');
        }
      } catch (err) {
        this.emit(started);
        throw err;
      }

      all = parseTasks(await this.readTasks());
      queue = all.filter((t) => selected.has(t.id) && !t.done); // file order, open tasks only
      // Selected tasks that are already done count as finished in the saved state.
      for (const t of all) if (selected.has(t.id) && t.done) this.taskStatus.set(t.id, 'done');

      const planNote = this.isolation.isolation === 'branch' && queue.length > 0 ? await this.setUpBranch(change) : undefined;
      this.emit({
        ...started,
        isolation: this.isolation.isolation,
        ...(this.isolation.warning ? { warning: this.isolation.warning } : {}),
        ...(this.session ? { sessionId: this.session.id, branch: this.session.branch } : {}),
      });
      if (planNote) this.emit({ type: 'log', text: planNote, stream: 'system' });

      const unknown = taskIds.filter((id) => !all.some((t) => t.id === id));
      if (unknown.length > 0) this.emit({ type: 'log', text: `Unknown task ids ignored: ${unknown.join(', ')}`, stream: 'system' });
      for (const t of all) {
        if (selected.has(t.id) && t.done) this.emit({ type: 'log', text: `Skipping ${t.id}: already done.`, stream: 'system' });
      }
    }
    const specPaths = await contextPaths(this.root, change);
    const ctx: TaskCtx = {
      change,
      specPaths,
      model,
      mode,
      // Parallel calls split the remaining budget so they cannot overshoot it together.
      budgetShare: agents > 1 ? (remaining) => Math.max(0.01, Math.floor((remaining / agents) * 100) / 100) : (remaining) => remaining,
    };
    let anyFailed = false;

    // Dependencies (After: hints) and finished tasks, shared by both modes.
    const queued = new Set(queue.map((t) => t.id));
    const finished = new Map<string, string>();
    // Resume: tasks that finished before the pause still count (done ones satisfy dependencies, failed ones skip dependents).
    for (const [id, s] of Object.entries(resume?.taskStatus ?? {})) {
      if (!selected.has(id)) continue;
      queued.add(id);
      finished.set(id, s);
    }
    /** The run ends `paused` when a pause stopped it while selected tasks were still unfinished. */
    const pausedOr = (status: Exclude<RunStatus, 'running'>): { status: Exclude<RunStatus, 'running'> } =>
      this.pauseRequested && queue.some((t) => { const s = finished.get(t.id); return s === undefined || s === 'stopped'; }) ? { status: 'paused' } : { status };
    const problems = dependencyProblems(queue, all);
    if (problems.unknown.length > 0) {
      this.emit({ type: 'log', text: `Ignoring unknown task ids in After: hints: ${problems.unknown.join(', ')}`, stream: 'system' });
    }
    if (problems.unselectedOpen.length > 0) {
      this.emit({ type: 'log', text: `Treating dependencies that are not part of this run as satisfied: ${problems.unselectedOpen.join(', ')}`, stream: 'system' });
    }
    for (const cycle of problems.cycles) {
      this.emit({ type: 'log', text: `Error: tasks ${cycle.join(', ')} depend on each other (After: cycle); skipping them.`, stream: 'stderr' });
      for (const id of cycle) {
        const task = queue.find((t) => t.id === id)!;
        await this.finishTask(task, 'skipped', 0, undefined, false);
        finished.set(id, 'skipped');
        anyFailed = true;
      }
    }
    /** Ends tasks whose queued dependency finished unsuccessfully. */
    const skipFailedDependents = async (): Promise<void> => {
      for (let changed = true; changed; ) {
        changed = false;
        for (const task of queue) {
          if (finished.has(task.id) || this.taskStatus.get(task.id) === 'running') continue;
          const dep = failedDependency(task, finished, queued);
          if (dep === undefined) continue;
          this.emit({ type: 'log', text: `Skipping ${task.id}: it depends on ${dep}, which ended ${finished.get(dep)}.`, stream: 'system', taskId: task.id });
          await this.finishTask(task, 'skipped', 0, undefined, false);
          finished.set(task.id, 'skipped');
          anyFailed = true;
          changed = true;
        }
      }
    };

    if (agents <= 1) {
      for (;;) {
        if (this.stopped || this.pauseRequested) break;
        await skipFailedDependents();
        const { task } = nextEligible(queue, [], finished, queued);
        if (!task) break;
        const r = await this.runTask(task, ctx, async () => this.sequentialEnv(task, change));
        finished.set(task.id, r.status);
        if (r.budget) return { status: 'budget_exceeded' };
        if (r.status === 'stopped') return pausedOr('stopped');
        if (r.status === 'blocked') return { status: 'blocked' };
        if (r.status !== 'done') anyFailed = true;
      }
      return pausedOr(this.stopped ? 'stopped' : anyFailed ? 'failed' : 'completed');
    }

    // Parallel: up to `agents` tasks at once; the first eligible task in file order starts whenever an agent is free.
    await removeRunWorktrees(this.root, undefined, this.deps.git).catch(() => undefined);
    let halt: Exclude<RunStatus, 'running'> | undefined;
    let firstError: unknown;
    const announcedWaiting = new Set<string>();
    try {
      const running = new Map<string, { task: Task; promise: Promise<void> }>();
      const fill = async (): Promise<void> => {
        await skipFailedDependents();
        while (halt === undefined && !this.stopped && !this.pauseRequested && running.size < agents) {
          const { task, waiting } = nextEligible(queue, [...running.values()].map((r) => r.task), finished, queued);
          for (const w of waiting) {
            if (announcedWaiting.has(w.taskId)) continue;
            announcedWaiting.add(w.taskId);
            this.emit({ type: 'task_waiting', taskId: w.taskId, reason: w.reason });
          }
          if (!task) break;
          const promise: Promise<void> = this.runTask(task, ctx, () => this.parallelEnv(task, change))
            .then((r) => {
              finished.set(task.id, r.status);
              if (r.budget) halt ??= 'budget_exceeded';
              else if (r.status === 'blocked') halt ??= 'blocked';
              else if (r.status !== 'done') anyFailed = true;
            })
            .catch((err: unknown) => {
              finished.set(task.id, 'failed');
              firstError ??= err;
              halt ??= 'error';
            })
            .finally(() => running.delete(task.id));
          running.set(task.id, { task, promise });
        }
      };
      await fill();
      while (running.size > 0) {
        await Promise.race([...running.values()].map((r) => r.promise));
        await fill();
      }
    } finally {
      await removeRunWorktrees(this.root, this.id, this.deps.git).catch(() => undefined);
    }
    if (firstError !== undefined) throw firstError;
    if (this.stopped && !this.pauseRequested) return { status: 'stopped' };
    if (halt) return { status: halt };
    return pausedOr(this.stopped ? 'stopped' : anyFailed ? 'failed' : 'completed');
  }

  /**
   * Runs the reviewer agent on the task's staged diff. Returns its verdict, or why it did not run.
   * Needs branch isolation: without a base commit there is no reliable diff.
   */
  private async runReviewer(
    task: Task,
    change: string,
    attempt: number,
    specPaths: string[],
    runModel: string | undefined,
    env: TaskEnv,
    budgetShare: (remaining: number) => number,
  ): Promise<ReviewVerdict | 'skipped' | 'budget' | 'stopped'> {
    const base = env.diffBase();
    if (this.isolation.isolation !== 'branch' || !base) {
      if (!this.reviewerWarned) {
        this.reviewerWarned = true;
        this.emit({ type: 'log', text: 'The reviewer agent needs branch isolation (a git repo with review branches); skipping review for this run.', stream: 'system' });
      }
      return 'skipped';
    }
    if (this.totalCostUsd >= this.config.runBudgetUsd) return 'budget';
    await env.git.stageAll();
    const diff = await env.git.stagedDiff(base);
    const prompt = buildReviewerPrompt({ change, task: { id: task.id, title: task.title, body: task.body }, specPaths, diff, ...(task.files ? { files: task.files } : {}) });
    const model = this.config.reviewerModel ?? runModel;
    const args = buildReviewerArgs(prompt, { model, maxBudgetUsd: budgetShare(this.config.runBudgetUsd - this.totalCostUsd) });
    const outcome = await this.runClaudeAttempt(args, task.id, attempt, { role: 'reviewer', cwd: env.cwd });
    if (outcome === undefined || this.stopped) return 'stopped';
    const verdict = parseVerdict(outcome.text);
    if (verdict.verdict === 'inconclusive') {
      this.emit({ type: 'log', text: `Reviewer answer was inconclusive (${verdict.summary}); not blocking.`, stream: 'system', taskId: task.id });
    }
    this.emit({
      type: 'review_result',
      taskId: task.id,
      attempt,
      verdict: verdict.verdict,
      summary: verdict.summary,
      findings: verdict.findings,
      costUsd: round(outcome.costUsd),
      totalCostUsd: round(this.totalCostUsd),
      ...(model ? { model } : {}),
      ...outcome.usage,
    });
    return verdict;
  }

  /** Branch mode: one commit per passing task, recorded in the review session. */
  private async commitPassedTask(task: Task, change: string, verdict?: ReviewVerdict): Promise<string | undefined> {
    if (this.isolation.isolation !== 'branch' || !this.session) {
      await this.checkpoint(task);
      return undefined;
    }
    const commit = await this.git.commitTask(task.id, task.title, this.session.id);
    await this.recordCommit(task, change, commit, verdict);
    return commit;
  }

  /** Records a landed task commit in the review session and makes it the last good commit. */
  private async recordCommit(task: Task, change: string, commit: string, verdict?: ReviewVerdict): Promise<void> {
    if (!this.session) return;
    this.session = upsertTask(this.session, { taskId: task.id, title: task.title, change, commit });
    if (verdict) {
      this.session = { ...this.session, tasks: this.session.tasks.map((t) => (t.taskId === task.id && t.change === change ? { ...t, review: verdict } : t)) };
    }
    await saveSession(this.root, this.session);
    this.lastGood = commit;
    this.emit({ type: 'log', text: `Committed ${task.id} as ${commit.slice(0, 8)} on ${this.session.branch}.`, stream: 'system', taskId: task.id });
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

/**
 * Why a paused or interrupted run cannot be resumed, or undefined when it can. Changes nothing.
 * Resume never redoes or merges silently: anything that moved under the run is refused.
 */
export async function checkResume(root: string, state: RunState, gitRunner?: GitRunner): Promise<string | undefined> {
  if (state.status !== 'paused' && state.status !== 'interrupted') return `Run ${state.runId} is ${state.status}; only paused or interrupted runs can be resumed.`;
  if (!existsSync(tasksPath(root, state.change))) return `The change ${state.change} no longer exists; start a new run.`;
  try {
    await loadConfig(root);
  } catch (err) {
    return `The repo config is invalid (${(err as Error).message}); fix it in Settings first.`;
  }
  if (state.branch) {
    const git = createGit(root, gitRunner);
    if (!(await git.branchExists(state.branch))) return `The run branch ${state.branch} no longer exists; start a new run.`;
    const head = (await git.must(['rev-parse', `refs/heads/${state.branch}`])).trim();
    if (state.lastGoodCommit && head !== state.lastGoodCommit) {
      return `The run branch moved since the run was paused (${state.branch} is at ${head.slice(0, 8)}, the run expected ${state.lastGoodCommit.slice(0, 8)}); start a new run.`;
    }
    const current = await git.currentBranch();
    if (current !== state.branch) return `Check out ${state.branch} to resume this run (currently on ${current ?? 'a detached HEAD'}).`;
  }
  if (tasksHashOf(root, state.change) !== state.tasksHash) {
    return 'tasks.md changed since the run was paused (beyond checkboxes); start a new run so the new tasks are picked up.';
  }
  if (state.branch) {
    const dirty = await createGit(root, gitRunner).dirtyPaths();
    if (dirty.length > 0) {
      const list = dirty.slice(0, 5).join(', ') + (dirty.length > 5 ? `, and ${dirty.length - 5} more` : '');
      const hint = state.status === 'interrupted' && state.lastGoodCommit ? ` After a crash these are usually leftovers of the unfinished attempt (git reset --hard ${state.lastGoodCommit.slice(0, 8)} removes them).` : '';
      return `The working tree has uncommitted changes (${list}); commit, stash or discard them to resume.${hint}`;
    }
  }
  return undefined;
}

/** Builds the run that continues a paused or interrupted one: same id, log, budget, attempts and branch. */
export function resumeRunner(state: RunState, options: { root: string; config: RalphConfig; deps?: Partial<RunnerDeps> }): ImplementRun {
  return new ImplementRun(
    {
      root: options.root,
      config: applySnapshot(options.config, state.configSnapshot),
      change: state.change,
      taskIds: state.taskIds,
      mode: state.mode,
      ...(state.model ? { model: state.model } : {}),
      agents: state.agents,
      ...(state.reviewerNote ? { reviewerNote: state.reviewerNote } : {}),
      ...(state.extraInstructions ? { extraInstructions: state.extraInstructions } : {}),
      ...(options.deps ? { deps: options.deps } : {}),
    },
    state,
  );
}
