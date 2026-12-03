/**
 * Project language detection: file-based, read-only, repo root only, first match wins.
 * Drives the default validators, default allowed tools, worktree linking and one prompt line.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Validator } from './config.js';

import { LANGUAGE_NAMES, LANGUAGES, type DetectedLanguage, type KnownLanguage, type ProjectLanguage } from './language-names.js';

export { LANGUAGE_NAMES, LANGUAGES, noValidatorsMessage } from './language-names.js';
export type { DetectedLanguage, KnownLanguage, ProjectLanguage } from './language-names.js';

/** Marker files per language, in detection order. */
const MARKERS: ReadonlyArray<readonly [KnownLanguage, readonly string[]]> = [
  ['node', ['package.json']],
  ['python', ['pyproject.toml', 'requirements.txt', 'pytest.ini', 'setup.py', 'Pipfile']],
  ['go', ['go.mod']],
  ['rust', ['Cargo.toml']],
  ['php', ['composer.json']],
  ['java', ['pom.xml', 'build.gradle', 'build.gradle.kts']],
];

export function isKnownLanguage(value: unknown): value is KnownLanguage {
  return typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value);
}

export function detectLanguage(root: string): DetectedLanguage {
  const found: Array<{ language: KnownLanguage; marker: string }> = [];
  for (const [language, files] of MARKERS) {
    const marker = files.find((f) => existsSync(path.join(root, f)));
    if (marker) found.push({ language, marker });
  }
  const [first, ...rest] = found;
  if (!first) return { language: 'unknown', alsoDetected: [] };
  return { language: first.language, marker: first.marker, alsoDetected: rest.map((r) => r.language) };
}

const BASE_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep'] as const;
const SHELL_TOOLS: Record<ProjectLanguage, readonly string[]> = {
  node: ['Bash(npm run *)', 'Bash(npm test*)', 'Bash(npx vitest *)', 'Bash(node --test*)'],
  python: ['Bash(python -m pytest *)', 'Bash(python -m unittest *)', 'Bash(ruff *)', 'Bash(mypy *)'],
  go: ['Bash(go test *)', 'Bash(go vet *)', 'Bash(go build *)', 'Bash(go fmt *)'],
  rust: ['Bash(cargo test *)', 'Bash(cargo clippy *)', 'Bash(cargo build *)', 'Bash(cargo fmt *)'],
  php: ['Bash(vendor/bin/phpunit *)', 'Bash(composer *)'],
  java: ['Bash(mvn test *)', 'Bash(./gradlew test *)'],
  // Unknown repos keep today's defaults.
  unknown: ['Bash(npm run *)', 'Bash(npm test*)', 'Bash(npx vitest *)', 'Bash(node --test*)'],
};

/** The default `allowedTools` for a language. Never a bare `Bash` or `Bash(*)`. */
export function defaultAllowedTools(language: ProjectLanguage): string[] {
  return [...BASE_TOOLS, ...SHELL_TOOLS[language]];
}

function readText(root: string, file: string): string {
  try {
    return readFileSync(path.join(root, file), 'utf8').toLowerCase();
  } catch {
    return '';
  }
}

const has = (root: string, ...files: string[]): boolean => files.some((f) => existsSync(path.join(root, f)));

/** `pnpm run x` / `yarn x` / `bun run x` / `npm run x`, from the lockfile. */
export function nodeRunPrefix(root: string): string {
  if (has(root, 'pnpm-lock.yaml')) return 'pnpm run';
  if (has(root, 'yarn.lock')) return 'yarn';
  if (has(root, 'bun.lockb', 'bun.lock')) return 'bun run';
  return 'npm run';
}

/**
 * Validators for a non-Node language, in the order typecheck, test, lint, build. A validator is only
 * included when its tool's config is present, so detection never invents a command that fails.
 */
export function detectLanguageValidators(root: string, language: ProjectLanguage, platform: NodeJS.Platform = process.platform): Validator[] {
  const out: Validator[] = [];
  const add = (id: string, command: string): void => {
    out.push({ id, command });
  };
  switch (language) {
    case 'python': {
      const pyproject = readText(root, 'pyproject.toml');
      const setupCfg = readText(root, 'setup.cfg');
      const tox = readText(root, 'tox.ini');
      if (has(root, 'mypy.ini', '.mypy.ini') || pyproject.includes('mypy') || setupCfg.includes('[mypy')) add('typecheck', 'mypy .');
      if (has(root, 'pytest.ini') || pyproject.includes('pytest') || setupCfg.includes('[tool:pytest]') || tox.includes('[pytest]')) add('test', 'python -m pytest -q');
      else add('test', 'python -m unittest');
      if (has(root, 'ruff.toml', '.ruff.toml') || pyproject.includes('ruff')) add('lint', 'ruff check .');
      else if (has(root, '.flake8') || setupCfg.includes('[flake8]') || tox.includes('[flake8]')) add('lint', 'flake8 .');
      break;
    }
    case 'go':
      add('test', 'go test ./...');
      add('lint', 'go vet ./...');
      add('build', 'go build ./...');
      break;
    case 'rust':
      add('test', 'cargo test');
      if (readText(root, 'Cargo.toml').includes('clippy') || readText(root, '.cargo/config.toml').includes('clippy')) add('lint', 'cargo clippy -- -D warnings');
      add('build', 'cargo build');
      break;
    case 'php': {
      if (has(root, 'phpunit.xml', 'phpunit.xml.dist')) add('test', 'vendor/bin/phpunit');
      else {
        try {
          const composer: unknown = JSON.parse(readFileSync(path.join(root, 'composer.json'), 'utf8'));
          const scripts = (composer as { scripts?: Record<string, unknown> } | null)?.scripts;
          if (scripts && typeof scripts === 'object' && 'test' in scripts) add('test', 'composer test');
        } catch {
          // no usable composer.json scripts
        }
      }
      if (has(root, 'phpstan.neon', 'phpstan.neon.dist')) add('lint', 'vendor/bin/phpstan analyse');
      break;
    }
    case 'java': {
      const checkstyle = has(root, 'checkstyle.xml', 'config/checkstyle/checkstyle.xml');
      if (has(root, 'pom.xml')) {
        add('test', 'mvn test');
        if (checkstyle) add('lint', 'mvn checkstyle:check');
        add('build', 'mvn package -DskipTests');
      } else {
        const gradle = platform === 'win32' && has(root, 'gradlew.bat') ? 'gradlew.bat' : has(root, 'gradlew') ? './gradlew' : 'gradle';
        add('test', `${gradle} test`);
        if (checkstyle) add('lint', `${gradle} checkstyleMain`);
        add('build', `${gradle} build -x test`);
      }
      break;
    }
    default:
      break;
  }
  return out;
}

/** A short tool name for a validator command: "python -m pytest -q" → "pytest", "go test ./..." → "go test". */
export function toolName(command: string): string {
  const t = command.trim().split(/\s+/);
  if (/^python3?$/.test(t[0] ?? '') && t[1] === '-m' && t[2]) return t[2];
  if ((t[0] ?? '').startsWith('vendor/bin/')) return t[0]!.slice('vendor/bin/'.length);
  const words = t.filter((w, i) => i === 0 || !(w.startsWith('-') || w.startsWith('.')));
  return words.slice(0, words[1] === 'run' ? 3 : 2).join(' ');
}

/** The one prompt line naming the project language, or undefined for unknown repos. */
export function languagePromptLine(language: ProjectLanguage | undefined, validators: Validator[]): string | undefined {
  if (!language || language === 'unknown') return undefined;
  const tools = [...new Set(validators.map((v) => toolName(v.command)))].filter(Boolean);
  return `Project language: ${LANGUAGE_NAMES[language]}.${tools.length > 0 ? ` Use ${tools.join(', ')} as configured.` : ''}`;
}
