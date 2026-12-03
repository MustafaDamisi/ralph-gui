import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RalphConfig } from './config.js';
import { buildClaudeArgs } from './claude.js';
import type { RunStatus } from './events.js';
import { buildCommitMessagePrompt, buildPlanPrompt, parseCommitMessage } from './prompts.js';
import { annotateOpenTasks, ArchiveError, computeSpecMerge, type MergeResult } from './archive.js';
import { changeDir, listSpecFiles, readChange } from './change.js';
import { BaseRun, type RunExtra, type RunnerDeps } from './runner.js';
import { runValidators } from './validators.js';
import { listChanges } from './workspace.js';
import { noValidatorsMessage } from './language-names.js';

/** File tools only: a plan run writes markdown and never gets a shell. */
export const PLAN_ALLOWED_TOOLS: readonly string[] = ['Read', 'Write', 'Edit', 'Glob', 'Grep'];

export function buildPlanArgs(prompt: string, config: Pick<RalphConfig, 'model' | 'runBudgetUsd'> & Partial<Pick<RalphConfig, 'loadMcpServers'>>, modelOverride?: string): string[] {
  const model = modelOverride ?? config.model;
  return buildClaudeArgs(prompt, { allowedTools: PLAN_ALLOWED_TOOLS, ...(config.loadMcpServers === false ? { noMcp: true } : {}), ...(model ? { model } : {}) }, config.runBudgetUsd);
}

async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** The plan prompt for an idea (with openspec/project.md when present): used by PlanRun and its preview. */
export async function planPromptFor(root: string, idea: string): Promise<string> {
  const projectMd = await readOptional(path.join(root, 'openspec', 'project.md'));
  return buildPlanPrompt({ idea, ...(projectMd !== undefined ? { projectMd } : {}) });
}

/**
 * Computes the archive's spec merge for a change without writing anything (also the Archive
 * dialog's preview). Throws ArchiveError when a MODIFIED/REMOVED name is missing or an ADDED one exists.
 */
export async function computeChangeMerge(root: string, change: string, date: string): Promise<MergeResult & { originals: Map<string, string | undefined> }> {
  const source = changeDir(root, change);
  const specsDir = path.join(root, 'openspec', 'specs');
  const deltas = new Map<string, string>();
  for (const rel of await listSpecFiles(root, change)) {
    const domain = rel.split('/')[1];
    if (!domain || !rel.endsWith('/spec.md') || rel.split('/').length !== 3) continue;
    deltas.set(domain, await readFile(path.join(source, ...rel.split('/')), 'utf8'));
  }
  const current = new Map<string, string | undefined>();
  for (const domain of deltas.keys()) {
    current.set(domain, await readFile(path.join(specsDir, domain, 'spec.md'), 'utf8').catch(() => undefined));
  }
  return { ...computeSpecMerge(current, deltas, { change, date }), originals: current };
}

export interface PlanRunOptions {
  root: string;
  config: RalphConfig;
  idea: string;
  /** Overrides config.model for this run only. */
  model?: string;
  deps?: Partial<RunnerDeps>;
}

/** Runs Claude once with the bundled planning procedure, then reports new change folders. */
export class PlanRun extends BaseRun {
  readonly kind = 'plan' as const;

  constructor(private readonly options: PlanRunOptions) {
    super(options.root, options.config, options.deps);
  }

  protected async execute(): Promise<{ status: Exclude<RunStatus, 'running'>; extra: { newChanges: string[] } }> {
    const model = this.options.model ?? this.config.model;
    this.emit({ type: 'run_started', kind: 'plan', budgetUsd: this.config.runBudgetUsd, ...(model ? { model } : {}) });
    const beforeChanges = new Set(await listChanges(this.root));
    const prompt = await planPromptFor(this.root, this.options.idea);
    this.emit({ type: 'attempt_started', attempt: 1 });
    const outcome = await this.runClaudeAttempt(buildPlanArgs(prompt, this.config, this.options.model), undefined, 1);
    const newChanges = (await listChanges(this.root)).filter((c) => !beforeChanges.has(c));
    if (outcome === undefined) return { status: 'stopped', extra: { newChanges } };
    if (newChanges.length === 0) {
      this.emit({ type: 'log', text: 'Claude finished but no new change folder with a tasks.md was found.', stream: 'system' });
    }
    return { status: outcome.isError || newChanges.length === 0 ? 'failed' : 'completed', extra: { newChanges } };
  }
}

/**
 * Claude Code's own system prompt alone costs more than $0.10 with Opus, so a lower budget makes the
 * CLI stop with an error after the message is written. $0.50 covers one call with any model.
 */
export const COMMIT_MESSAGE_BUDGET_USD = 0.5;

export type ModelSource = 'picker' | 'settings' | 'default';

/** The commit-message model: the dialog's picker, then `commitModel` from Settings, then Claude Code's default. */
export function resolveCommitModel(config: Pick<RalphConfig, 'commitModel'>, picker?: string): { model: string | undefined; source: ModelSource } {
  if (picker) return { model: picker, source: 'picker' };
  if (config.commitModel) return { model: config.commitModel, source: 'settings' };
  return { model: undefined, source: 'default' };
}

export const COMMIT_SYSTEM_PROMPT = 'You write git commit messages from a diff. Reply with only the commit message, following the rules in the request.';

/** One read-only Claude call: no tools, no MCP servers, its own short system prompt, permission mode `default`. */
export function buildCommitMessageArgs(diff: string, model: string | undefined): string[] {
  // A pure text task: no tools, no MCP servers and a two-line system prompt instead of Claude Code's,
  // which cuts the call from ~50,000 tokens of fixed overhead to a few thousand.
  return buildClaudeArgs(
    buildCommitMessagePrompt(diff),
    { allowedTools: [], permissionMode: 'default', tools: '', noMcp: true, systemPrompt: COMMIT_SYSTEM_PROMPT, ...(model ? { model } : {}) },
    COMMIT_MESSAGE_BUDGET_USD,
  );
}

export interface CommitMessageRunOptions {
  root: string;
  config: RalphConfig;
  /** The diff text from buildCommitDiff (never containing excluded files). */
  diff: string;
  /** The dialog's model choice, if any. */
  model?: string;
  deps?: Partial<RunnerDeps>;
}

/** Commit with AI, step 1: asks Claude for a commit message. Never commits anything. */
export class CommitMessageRun extends BaseRun {
  readonly kind = 'commit-message' as const;
  /** The parsed message once the run completed. */
  message: string | undefined;
  costUsd = 0;
  readonly model: string | undefined;
  readonly modelSource: ModelSource;
  /** The last text Claude wrote, kept in case the CLI ends with an error after writing the message. */
  private lastText: string | undefined;

  constructor(private readonly options: CommitMessageRunOptions) {
    super(options.root, options.config, options.deps);
    const resolved = resolveCommitModel(options.config, options.model);
    this.model = resolved.model;
    this.modelSource = resolved.source;
  }

  protected async execute(): Promise<{ status: Exclude<RunStatus, 'running'>; extra?: RunExtra }> {
    this.emit({ type: 'run_started', kind: 'commit-message', budgetUsd: COMMIT_MESSAGE_BUDGET_USD, ...(this.model ? { model: this.model } : {}) });
    if (this.options.diff.trim() === '') return { status: 'failed', extra: { error: 'Nothing to describe: the selected changes have no diff.' } };
    this.emit({ type: 'attempt_started', attempt: 1 });
    const outcome = await this.runClaudeAttempt(buildCommitMessageArgs(this.options.diff, this.model), undefined, 1);
    if (outcome === undefined) return { status: 'stopped' };
    this.costUsd = outcome.costUsd;
    const overBudget = outcome.costUsd >= COMMIT_MESSAGE_BUDGET_USD;
    // The CLI may end with an error (e.g. the budget ran out) after Claude already wrote the message: keep it.
    const message = parseCommitMessage(outcome.isError ? (outcome.text && outcome.text.trim() !== '' ? outcome.text : this.lastText) : outcome.text);
    if (message === '') {
      const why = overBudget
        ? `Claude stopped before answering: the commit message budget of $${COMMIT_MESSAGE_BUDGET_USD.toFixed(2)} was used up (this call cost $${outcome.costUsd.toFixed(2)}). Pick a cheaper model, or set commitModel in Settings.`
        : outcome.isError
          ? `Claude ended with an error${outcome.text ? `: ${outcome.text}` : ''} (exit code ${outcome.exitCode ?? 'none'}).`
          : 'Claude returned an empty message';
      return { status: 'failed', extra: { error: why } };
    }
    if (outcome.isError) {
      this.emit({
        type: 'log',
        text: `Claude ended with an error after writing the message${overBudget ? ` (budget $${COMMIT_MESSAGE_BUDGET_USD.toFixed(2)} used up, cost $${outcome.costUsd.toFixed(2)})` : ''}; using the message it wrote.`,
        stream: 'system',
      });
    }
    this.message = message;
    return { status: 'completed' };
  }

  protected override emit(body: Parameters<BaseRun['emit']>[0]): void {
    super.emit(body);
    if (body.type === 'log' && body.stream === 'stdout' && !body.text.startsWith('→ ') && !/^Claude session started/.test(body.text)) this.lastText = body.text;
  }
}

export interface ValidateRunOptions {
  root: string;
  config: RalphConfig;
  deps?: Partial<RunnerDeps>;
}

/** Runs the configured validators once, without Claude. */
export class ValidateRun extends BaseRun {
  readonly kind = 'validate' as const;

  constructor(options: ValidateRunOptions) {
    super(options.root, options.config, options.deps);
  }

  protected async execute(): Promise<{ status: Exclude<RunStatus, 'running'> }> {
    this.emit({ type: 'run_started', kind: 'validate' });
    if (this.config.validators.length === 0) {
      this.emit({ type: 'log', text: noValidatorsMessage(this.config.projectLanguage), stream: 'system' });
    }
    const results = await runValidators(this.config.validators, {
      cwd: this.root,
      exec: this.deps.exec,
      now: this.deps.now,
      signal: this.signal,
      failFast: false,
      timeoutMs: this.config.validatorTimeoutMs,
      onResult: (r) => this.emit({ type: 'validator_result', ...r }),
    });
    return { status: results.every((r) => r.passed) ? 'completed' : 'failed' };
  }
}

export interface ArchiveRunOptions {
  root: string;
  config: RalphConfig;
  change: string;
  /** Open task ids the user explicitly allows to stay open. */
  allowOpen?: string[];
  deps?: Partial<RunnerDeps>;
}

function localDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Validators → spec merge (all or nothing) → note allowed open tasks → move the change to
 * `openspec/archive/<name>/`. Never commits.
 */
export class ArchiveRun extends BaseRun {
  readonly kind = 'archive' as const;

  constructor(private readonly options: ArchiveRunOptions) {
    super(options.root, options.config, options.deps);
  }

  protected async execute(): Promise<{ status: Exclude<RunStatus, 'running'>; extra?: RunExtra }> {
    const { change, allowOpen = [] } = this.options;
    this.emit({ type: 'run_started', kind: 'archive', change });
    const fail = (error: string): { status: 'failed'; extra: RunExtra } => {
      this.emit({ type: 'log', text: error, stream: 'system' });
      return { status: 'failed', extra: { error } };
    };

    const details = await readChange(this.root, change);
    if (!details) return fail(`Change not found: ${change}`);
    const open = details.tasks.filter((t) => !t.done).map((t) => t.id);
    const notAllowed = open.filter((id) => !allowOpen.includes(id));
    if (notAllowed.length > 0) return fail(`Open tasks must be done or explicitly allowed before archiving: ${notAllowed.join(', ')}`);

    const source = changeDir(this.root, change);
    const target = path.join(this.root, 'openspec', 'archive', change);
    if (existsSync(target)) return fail(`openspec/archive/${change} already exists`);

    const results = await runValidators(this.config.validators, {
      cwd: this.root,
      exec: this.deps.exec,
      now: this.deps.now,
      signal: this.signal,
      failFast: false,
      timeoutMs: this.config.validatorTimeoutMs,
      onResult: (r) => this.emit({ type: 'validator_result', ...r }),
    });
    if (this.stopped) return { status: 'stopped' };
    const failing = results.filter((r) => !r.passed).map((r) => r.id);
    if (failing.length > 0) return fail(`Validators failed (${failing.join(', ')}); nothing was archived`);

    // Compute the whole merge in memory first: any error leaves every file untouched.
    const specsDir = path.join(this.root, 'openspec', 'specs');
    const date = localDate(this.deps.now());
    let merge;
    try {
      merge = await computeChangeMerge(this.root, change, date);
    } catch (err) {
      if (err instanceof ArchiveError) return fail(err.message);
      throw err;
    }

    const written: string[] = [];
    const tasksFile = path.join(source, 'tasks.md');
    try {
      for (const [domain, text] of merge.files) {
        const file = path.join(specsDir, domain, 'spec.md');
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, text, 'utf8');
        written.push(domain);
      }
      const openAllowed = open.filter((id) => allowOpen.includes(id));
      if (openAllowed.length > 0) await writeFile(tasksFile, annotateOpenTasks(details.tasksMd, openAllowed, date), 'utf8');
      await mkdir(path.dirname(target), { recursive: true });
      await rename(source, target);
    } catch (err) {
      // Put back what was already written so a failed archive changes nothing.
      for (const domain of written) {
        const file = path.join(specsDir, domain, 'spec.md');
        const original = merge.originals.get(domain);
        if (original === undefined) await rm(path.dirname(file), { recursive: true, force: true }).catch(() => undefined);
        else await writeFile(file, original, 'utf8').catch(() => undefined);
      }
      if (existsSync(tasksFile)) await writeFile(tasksFile, details.tasksMd, 'utf8').catch(() => undefined);
      return fail(`Archive failed and was rolled back: ${(err as Error).message}`);
    }

    for (const line of merge.log) this.emit({ type: 'log', text: line, stream: 'system' });
    this.emit({
      type: 'log',
      text: `Archived ${change} to openspec/archive/${change}/ and updated ${merge.files.size} spec(s). Nothing was committed.`,
      stream: 'system',
    });
    return { status: 'completed' };
  }
}
