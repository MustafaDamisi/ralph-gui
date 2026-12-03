import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  defaultAllowedTools,
  detectLanguage,
  detectLanguageValidators,
  isKnownLanguage,
  LANGUAGES,
  nodeRunPrefix,
  type KnownLanguage,
  type ProjectLanguage,
} from './language.js';

export interface Validator {
  id: string;
  command: string;
}

export interface RalphConfig {
  /** Values passed to `--allowedTools`, one per entry. */
  allowedTools: string[];
  /** Passed as `--model` when set. */
  model?: string;
  maxAttemptsPerTask: number;
  /** Total USD a single run may spend, summed from each attempt's `total_cost_usd`. */
  runBudgetUsd: number;
  /** Commit after each task that passes its validators. */
  checkpointCommits: boolean;
  /** `branch`: each run works on a `ralph/<id>` branch with per-task commits. `none`: edit in place. */
  isolation: Isolation;
  /** Command name used by "Open in editor" (no arguments, no paths). */
  editor: string;
  /** Reviewer agent after passing validators: off, advisory (never blocks) or blocking. */
  reviewer: ReviewerMode;
  /** Model for the reviewer; defaults to the run's model. */
  reviewerModel?: string;
  /** Model for Commit with AI; unset means Claude Code's default. */
  commitModel?: string;
  /** Built-in terminal tab enabled for this repo. */
  terminal: boolean;
  /** Parallel agents: "link" node_modules, "none", or a setup command run in each worktree. */
  worktreeSetup: string;
  /** Parallel agents: landing conflicts a task may resolve before it ends `conflict` (separate from attempts). */
  maxConflictRetries: number;
  /** Language override from `.ralph/config.json`; unset means detected on every load. */
  language?: KnownLanguage;
  /** The effective language (the override, else the detected one). Not a setting. */
  projectLanguage: ProjectLanguage;
  /** Implement runs stop validating at the first failing validator (Validate/Archive always run all). */
  failFastValidators: boolean;
  /** A validator running longer than this is killed and fails (default 10 minutes). */
  validatorTimeoutMs: number;
  /** "Prune old runs" deletes run logs older than this many days (0 = keep forever). */
  retentionDays: number;
  /**
   * Load the user's MCP servers in implement and plan runs (default true). Off saves their tool
   * definitions on every call. The reviewer and commit messages never load them.
   */
  loadMcpServers: boolean;
  validators: Validator[];
}

export type Isolation = 'branch' | 'none';
export type ReviewerMode = 'off' | 'advisory' | 'blocking';
export const REVIEWER_MODES: readonly ReviewerMode[] = ['off', 'advisory', 'blocking'];
export const ISOLATION_MODES: readonly Isolation[] = ['branch', 'none'];

export type BaseConfig = Omit<RalphConfig, 'validators'>;

/** The Node (and unknown-repo) default; other languages use defaultAllowedTools(language). */
export const DEFAULT_ALLOWED_TOOLS: readonly string[] = defaultAllowedTools('node');

export const DEFAULT_CONFIG: Readonly<BaseConfig> = {
  allowedTools: [...DEFAULT_ALLOWED_TOOLS],
  model: undefined,
  maxAttemptsPerTask: 3,
  runBudgetUsd: 5,
  checkpointCommits: false,
  isolation: 'branch',
  editor: 'code',
  reviewer: 'off',
  terminal: true,
  worktreeSetup: 'link',
  maxConflictRetries: 3,
  projectLanguage: 'unknown',
  failFastValidators: true,
  validatorTimeoutMs: 600_000,
  retentionDays: 90,
  loadMcpServers: true,
};

export const VALIDATOR_SCRIPTS = ['typecheck', 'test', 'lint', 'build'] as const;

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export function configPath(root: string): string {
  return path.join(root, '.ralph', 'config.json');
}

async function readIfExists(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

function isValidatorList(value: unknown): value is Validator[] {
  return (
    Array.isArray(value) &&
    value.every((v) => isRecord(v) && typeof v.id === 'string' && v.id !== '' && typeof v.command === 'string' && v.command !== '')
  );
}

function isPositiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Validates a parsed `.ralph/config.json` and shallow-merges it over the defaults.
 * Unknown keys are ignored. Throws a ConfigError for anything unsafe or malformed.
 */
export function mergeConfig(raw: unknown, detected: Validator[], detectedLanguage: ProjectLanguage = 'unknown'): RalphConfig {
  if (!isRecord(raw)) throw new ConfigError('.ralph/config.json must contain a JSON object');
  if ('language' in raw && raw.language !== undefined && raw.language !== null && !isKnownLanguage(raw.language)) {
    throw new ConfigError(`language must be one of ${LANGUAGES.join(', ')} (got ${JSON.stringify(raw.language)})`);
  }
  const override = isKnownLanguage(raw.language) ? raw.language : undefined;
  const projectLanguage: ProjectLanguage = override ?? detectedLanguage;

  if ('permissionMode' in raw && raw.permissionMode !== 'acceptEdits') {
    if (raw.permissionMode === 'bypassPermissions') {
      throw new ConfigError('permissionMode "bypassPermissions" is not allowed; Ralph GUI always runs Claude with acceptEdits');
    }
    throw new ConfigError(`permissionMode ${JSON.stringify(raw.permissionMode)} is not supported; only "acceptEdits" is allowed`);
  }

  const config: RalphConfig = { ...DEFAULT_CONFIG, allowedTools: defaultAllowedTools(projectLanguage), projectLanguage, validators: detected };
  if (override) config.language = override;

  if ('allowedTools' in raw) {
    if (!isStringArray(raw.allowedTools)) throw new ConfigError('allowedTools must be an array of strings');
    config.allowedTools = raw.allowedTools;
  }
  if ('model' in raw && raw.model !== undefined && raw.model !== null) {
    if (typeof raw.model !== 'string' || raw.model === '') throw new ConfigError('model must be a non-empty string');
    config.model = raw.model;
  }
  if ('maxAttemptsPerTask' in raw) {
    if (!isPositiveNumber(raw.maxAttemptsPerTask) || !Number.isInteger(raw.maxAttemptsPerTask)) {
      throw new ConfigError('maxAttemptsPerTask must be a positive integer');
    }
    config.maxAttemptsPerTask = raw.maxAttemptsPerTask;
  }
  if ('runBudgetUsd' in raw) {
    if (!isPositiveNumber(raw.runBudgetUsd)) throw new ConfigError('runBudgetUsd must be a positive number');
    config.runBudgetUsd = raw.runBudgetUsd;
  }
  if ('checkpointCommits' in raw) {
    if (typeof raw.checkpointCommits !== 'boolean') throw new ConfigError('checkpointCommits must be true or false');
    config.checkpointCommits = raw.checkpointCommits;
  }
  if ('reviewer' in raw) {
    if (!REVIEWER_MODES.includes(raw.reviewer as ReviewerMode)) throw new ConfigError('reviewer must be "off", "advisory" or "blocking"');
    config.reviewer = raw.reviewer as ReviewerMode;
  }
  if ('reviewerModel' in raw && raw.reviewerModel !== undefined && raw.reviewerModel !== null) {
    if (!isValidModelId(raw.reviewerModel)) throw new ConfigError('reviewerModel must be a model id such as "haiku"');
    config.reviewerModel = raw.reviewerModel;
  }
  if ('commitModel' in raw && raw.commitModel !== undefined && raw.commitModel !== null) {
    if (!isValidModelId(raw.commitModel)) throw new ConfigError('commitModel must be a model id such as "haiku"');
    config.commitModel = raw.commitModel;
  }
  if ('maxConflictRetries' in raw) {
    const n = raw.maxConflictRetries;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 10) throw new ConfigError('maxConflictRetries must be an integer from 0 to 10');
    config.maxConflictRetries = n;
  }
  if ('worktreeSetup' in raw) {
    if (typeof raw.worktreeSetup !== 'string' || raw.worktreeSetup.trim() === '') {
      throw new ConfigError('worktreeSetup must be "link", "none" or a setup command such as "npm ci"');
    }
    config.worktreeSetup = raw.worktreeSetup.trim();
  }
  if ('failFastValidators' in raw) {
    if (typeof raw.failFastValidators !== 'boolean') throw new ConfigError('failFastValidators must be true or false');
    config.failFastValidators = raw.failFastValidators;
  }
  if ('validatorTimeoutMs' in raw) {
    const n = raw.validatorTimeoutMs;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) throw new ConfigError('validatorTimeoutMs must be a positive integer (milliseconds)');
    config.validatorTimeoutMs = n;
  }
  if ('retentionDays' in raw) {
    const n = raw.retentionDays;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw new ConfigError('retentionDays must be an integer of at least 0 (0 keeps runs forever)');
    config.retentionDays = n;
  }
  if ('loadMcpServers' in raw) {
    if (typeof raw.loadMcpServers !== 'boolean') throw new ConfigError('loadMcpServers must be true or false');
    config.loadMcpServers = raw.loadMcpServers;
  }
  if ('terminal' in raw) {
    if (typeof raw.terminal !== 'boolean') throw new ConfigError('terminal must be true or false');
    config.terminal = raw.terminal;
  }
  if ('editor' in raw) {
    if (typeof raw.editor !== 'string' || !/^[A-Za-z0-9._-]+$/.test(raw.editor)) {
      throw new ConfigError('editor must be a plain command name such as "code" or "cursor"');
    }
    config.editor = raw.editor;
  }
  if ('isolation' in raw) {
    if (!ISOLATION_MODES.includes(raw.isolation as Isolation)) {
      throw new ConfigError(`isolation must be "branch" or "none" (got ${JSON.stringify(raw.isolation)})`);
    }
    config.isolation = raw.isolation as Isolation;
  }
  if ('validators' in raw) {
    if (!isValidatorList(raw.validators)) throw new ConfigError('validators must be an array of { id, command }');
    config.validators = raw.validators;
  }
  for (const tool of config.allowedTools) {
    if (/dangerously|bypassPermissions/i.test(tool)) throw new ConfigError(`allowedTools entry ${JSON.stringify(tool)} is not allowed`);
  }
  return config;
}

/**
 * Validators for the language (detected when not given). Node: one per known `package.json` script,
 * in the order typecheck, test, lint, build, run with the lockfile's package manager.
 */
export async function detectValidators(root: string, language?: ProjectLanguage): Promise<Validator[]> {
  const lang = language ?? detectLanguage(root).language;
  if (lang !== 'node') return detectLanguageValidators(root, lang);
  const text = await readIfExists(path.join(root, 'package.json'));
  if (text === undefined) return [];
  let pkg: unknown;
  try {
    pkg = JSON.parse(text);
  } catch {
    return [];
  }
  const scripts = isRecord(pkg) && isRecord(pkg.scripts) ? pkg.scripts : {};
  const prefix = nodeRunPrefix(root);
  return VALIDATOR_SCRIPTS.filter((name) => typeof scripts[name] === 'string').map((name) => ({
    id: name,
    command: `${prefix} ${name}`,
  }));
}

/** Loads `<root>/.ralph/config.json` (if present) merged over the defaults. */
export async function loadConfig(root: string): Promise<RalphConfig> {
  const text = await readIfExists(configPath(root));
  let raw: unknown = {};
  if (text !== undefined) {
    try {
      raw = JSON.parse(text);
    } catch (err) {
      throw new ConfigError(`.ralph/config.json is not valid JSON: ${(err as Error).message}`);
    }
  }
  // The override decides which validators and tools are detected; an invalid one is rejected by mergeConfig.
  const override = isRecord(raw) && isKnownLanguage(raw.language) ? raw.language : undefined;
  const language = override ?? detectLanguage(root).language;
  return mergeConfig(raw, await detectValidators(root, language), language);
}

/** The settings a user may write to `.ralph/config.json`. Anything else is rejected as a likely typo. */
export const CONFIG_KEYS = ['allowedTools', 'model', 'maxAttemptsPerTask', 'runBudgetUsd', 'checkpointCommits', 'isolation', 'editor', 'reviewer', 'reviewerModel', 'commitModel', 'terminal', 'worktreeSetup', 'maxConflictRetries', 'failFastValidators', 'validatorTimeoutMs', 'retentionDays', 'loadMcpServers', 'language', 'validators'] as const;

/** Model ids accepted for runs: Claude Code aliases (opus, sonnet, haiku) or full ids. */
export function isValidModelId(model: unknown): model is string {
  return typeof model === 'string' && /^[A-Za-z0-9._:[\]-]+$/.test(model) && model.length <= 100;
}

/**
 * Validates `values` with the same rules as loading, then writes exactly `values` (not the merged
 * defaults) to `.ralph/config.json`. On any error the existing file is left untouched.
 */
export async function writeConfig(root: string, values: unknown): Promise<void> {
  if (!isRecord(values)) throw new ConfigError('Settings must be a JSON object');
  const unknown = Object.keys(values).filter((k) => !(CONFIG_KEYS as readonly string[]).includes(k));
  if (unknown.length > 0) throw new ConfigError(`Unknown setting(s): ${unknown.join(', ')}`);
  mergeConfig(values, []);
  const file = configPath(root);
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(values, null, 2)}\n`, 'utf8');
  await rename(tmp, file);
}

const UNRESTRICTED_SHELL = /^Bash(\(\s*\*(\s+\*)?\s*\))?$/;

/** Human-readable warnings about risky settings (currently: unrestricted shell access). */
export function configWarnings(config: Pick<RalphConfig, 'allowedTools'>): string[] {
  return config.allowedTools
    .filter((tool) => UNRESTRICTED_SHELL.test(tool.trim()))
    .map((tool) => `"${tool}" gives Claude unrestricted shell access; prefer specific commands such as "Bash(npm run *)".`);
}
