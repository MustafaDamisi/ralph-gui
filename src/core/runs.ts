import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { RalphConfig } from './config.js';
import { buildClaudeArgs } from './claude.js';
import type { RunStatus } from './events.js';
import { buildPlanPrompt } from './prompts.js';
import { BaseRun, type RunnerDeps } from './runner.js';
import { runValidators } from './validators.js';
import { listChanges } from './workspace.js';

/** File tools only: a plan run writes markdown and never gets a shell. */
export const PLAN_ALLOWED_TOOLS: readonly string[] = ['Read', 'Write', 'Edit', 'Glob', 'Grep'];

export function buildPlanArgs(prompt: string, config: Pick<RalphConfig, 'model' | 'runBudgetUsd'>): string[] {
  return buildClaudeArgs(prompt, { allowedTools: PLAN_ALLOWED_TOOLS, ...(config.model ? { model: config.model } : {}) }, config.runBudgetUsd);
}

async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

export interface PlanRunOptions {
  root: string;
  config: RalphConfig;
  idea: string;
  deps?: Partial<RunnerDeps>;
}

/** Runs Claude once with the bundled planning procedure, then reports new change folders. */
export class PlanRun extends BaseRun {
  readonly kind = 'plan' as const;

  constructor(private readonly options: PlanRunOptions) {
    super(options.root, options.config, options.deps);
  }

  protected async execute(): Promise<{ status: Exclude<RunStatus, 'running'>; extra: { newChanges: string[] } }> {
    this.emit({ type: 'run_started', kind: 'plan', budgetUsd: this.config.runBudgetUsd });
    const beforeChanges = new Set(await listChanges(this.root));
    const projectMd = await readOptional(path.join(this.root, 'openspec', 'project.md'));
    const prompt = buildPlanPrompt({ idea: this.options.idea, ...(projectMd !== undefined ? { projectMd } : {}) });
    this.emit({ type: 'attempt_started', attempt: 1 });
    const outcome = await this.runClaudeAttempt(buildPlanArgs(prompt, this.config), undefined, 1);
    const newChanges = (await listChanges(this.root)).filter((c) => !beforeChanges.has(c));
    if (outcome === undefined) return { status: 'stopped', extra: { newChanges } };
    if (newChanges.length === 0) {
      this.emit({ type: 'log', text: 'Claude finished but no new change folder with a tasks.md was found.', stream: 'system' });
    }
    return { status: outcome.isError || newChanges.length === 0 ? 'failed' : 'completed', extra: { newChanges } };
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
      this.emit({ type: 'log', text: 'No validators found: add scripts to package.json or "validators" to .ralph/config.json.', stream: 'system' });
    }
    const results = await runValidators(this.config.validators, {
      cwd: this.root,
      exec: this.deps.exec,
      now: this.deps.now,
      signal: this.signal,
      onResult: (r) => this.emit({ type: 'validator_result', ...r }),
    });
    return { status: results.every((r) => r.passed) ? 'completed' : 'failed' };
  }
}
