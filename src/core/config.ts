import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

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
  validators: Validator[];
}

export type Isolation = 'branch' | 'none';
export const ISOLATION_MODES: readonly Isolation[] = ['branch', 'none'];

export type BaseConfig = Omit<RalphConfig, 'validators'>;

export const DEFAULT_ALLOWED_TOOLS: readonly string[] = [
  'Read',
  'Edit',
  'Write',
  'Glob',
  'Grep',
  'Bash(npm run *)',
  'Bash(npm test*)',
  'Bash(npx vitest *)',
];

export const DEFAULT_CONFIG: Readonly<BaseConfig> = {
  allowedTools: [...DEFAULT_ALLOWED_TOOLS],
  model: undefined,
  maxAttemptsPerTask: 5,
  runBudgetUsd: 5,
  checkpointCommits: false,
  isolation: 'branch',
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
export function mergeConfig(raw: unknown, detected: Validator[]): RalphConfig {
  if (!isRecord(raw)) throw new ConfigError('.ralph/config.json must contain a JSON object');

  if ('permissionMode' in raw && raw.permissionMode !== 'acceptEdits') {
    if (raw.permissionMode === 'bypassPermissions') {
      throw new ConfigError('permissionMode "bypassPermissions" is not allowed; Ralph GUI always runs Claude with acceptEdits');
    }
    throw new ConfigError(`permissionMode ${JSON.stringify(raw.permissionMode)} is not supported; only "acceptEdits" is allowed`);
  }

  const config: RalphConfig = { ...DEFAULT_CONFIG, allowedTools: [...DEFAULT_CONFIG.allowedTools], validators: detected };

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

/** One validator per known `package.json` script, in the order typecheck, test, lint, build. */
export async function detectValidators(root: string): Promise<Validator[]> {
  const text = await readIfExists(path.join(root, 'package.json'));
  if (text === undefined) return [];
  let pkg: unknown;
  try {
    pkg = JSON.parse(text);
  } catch {
    return [];
  }
  const scripts = isRecord(pkg) && isRecord(pkg.scripts) ? pkg.scripts : {};
  return VALIDATOR_SCRIPTS.filter((name) => typeof scripts[name] === 'string').map((name) => ({
    id: name,
    command: `npm run ${name}`,
  }));
}

/** Loads `<root>/.ralph/config.json` (if present) merged over the defaults. */
export async function loadConfig(root: string): Promise<RalphConfig> {
  const detected = await detectValidators(root);
  const text = await readIfExists(configPath(root));
  if (text === undefined) return mergeConfig({}, detected);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ConfigError(`.ralph/config.json is not valid JSON: ${(err as Error).message}`);
  }
  return mergeConfig(raw, detected);
}

/** The settings a user may write to `.ralph/config.json`. Anything else is rejected as a likely typo. */
export const CONFIG_KEYS = ['allowedTools', 'model', 'maxAttemptsPerTask', 'runBudgetUsd', 'checkpointCommits', 'isolation', 'validators'] as const;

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
