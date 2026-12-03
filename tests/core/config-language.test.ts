import { describe, expect, it } from 'vitest';
import { configWarnings, detectValidators, loadConfig, mergeConfig, writeConfig } from '../../src/core/config.js';
import { defaultAllowedTools, detectLanguage, detectLanguageValidators, languagePromptLine, LANGUAGES, noValidatorsMessage, toolName } from '../../src/core/language.js';
import { runValidators, type ExecFn } from '../../src/core/validators.js';
import { tempDir, writeTree } from './helpers.js';

async function repo(files: Record<string, string>): Promise<string> {
  const dir = await tempDir('ralph-lang-');
  await writeTree(dir, files);
  return dir;
}

describe('Language detection', () => {
  it('Each language from its marker', async () => {
    const cases: Array<[string, string]> = [
      ['package.json', 'node'],
      ['pyproject.toml', 'python'],
      ['go.mod', 'go'],
      ['Cargo.toml', 'rust'],
      ['composer.json', 'php'],
      ['pom.xml', 'java'],
      ['requirements.txt', 'python'],
      ['build.gradle.kts', 'java'],
    ];
    for (const [marker, language] of cases) {
      const dir = await repo({ [marker]: '{}' });
      expect(detectLanguage(dir)).toEqual({ language, marker, alsoDetected: [] });
    }
  });

  it('Monorepo and unknown', async () => {
    expect(detectLanguage(await repo({ 'package.json': '{}', 'pyproject.toml': '' }))).toEqual({ language: 'node', marker: 'package.json', alsoDetected: ['python'] });
    const empty = await repo({});
    expect(detectLanguage(empty)).toEqual({ language: 'unknown', alsoDetected: [] });
    expect(await detectValidators(empty)).toEqual([]);
  });

  it('only checks the repository root', async () => {
    expect(detectLanguage(await repo({ 'sub/package.json': '{}' })).language).toBe('unknown');
  });
});

describe('Validators per language', () => {
  it('Detect from scripts (npm by default)', async () => {
    const dir = await repo({ 'package.json': JSON.stringify({ scripts: { build: 'x', test: 'y' } }) });
    expect(await detectValidators(dir)).toEqual([
      { id: 'test', command: 'npm run test' },
      { id: 'build', command: 'npm run build' },
    ]);
  });

  it('Package manager from lockfile', async () => {
    const pkg = JSON.stringify({ scripts: { test: 'vitest' } });
    for (const [lock, command] of [
      ['pnpm-lock.yaml', 'pnpm run test'],
      ['yarn.lock', 'yarn test'],
      ['bun.lockb', 'bun run test'],
      ['bun.lock', 'bun run test'],
    ] as const) {
      expect(await detectValidators(await repo({ 'package.json': pkg, [lock]: '' }))).toEqual([{ id: 'test', command }]);
    }
  });

  it('Python only what is configured', async () => {
    const dir = await repo({ 'pyproject.toml': '[tool.pytest.ini_options]\naddopts = "-q"\n\n[tool.ruff]\nline-length = 100\n' });
    expect(await detectValidators(dir)).toEqual([
      { id: 'test', command: 'python -m pytest -q' },
      { id: 'lint', command: 'ruff check .' },
    ]);
    // Nothing configured: unittest (stdlib) only, no lint or typecheck invented.
    expect(await detectValidators(await repo({ 'requirements.txt': 'requests\n' }))).toEqual([{ id: 'test', command: 'python -m unittest' }]);
    // mypy and flake8 from their own config files.
    expect(await detectValidators(await repo({ 'setup.py': '', 'mypy.ini': '', '.flake8': '' }))).toEqual([
      { id: 'typecheck', command: 'mypy .' },
      { id: 'test', command: 'python -m unittest' },
      { id: 'lint', command: 'flake8 .' },
    ]);
  });

  it('Go and Rust', async () => {
    expect(await detectValidators(await repo({ 'go.mod': 'module x\n' }))).toEqual([
      { id: 'test', command: 'go test ./...' },
      { id: 'lint', command: 'go vet ./...' },
      { id: 'build', command: 'go build ./...' },
    ]);
    expect(await detectValidators(await repo({ 'Cargo.toml': '[package]\nname = "x"\n' }))).toEqual([
      { id: 'test', command: 'cargo test' },
      { id: 'build', command: 'cargo build' },
    ]);
    expect((await detectValidators(await repo({ 'Cargo.toml': '[lints.clippy]\nall = "warn"\n' }))).map((v) => v.id)).toEqual(['test', 'lint', 'build']);
  });

  it('PHP and Java', async () => {
    expect(await detectValidators(await repo({ 'composer.json': '{}', 'phpunit.xml': '', 'phpstan.neon': '' }))).toEqual([
      { id: 'test', command: 'vendor/bin/phpunit' },
      { id: 'lint', command: 'vendor/bin/phpstan analyse' },
    ]);
    expect(await detectValidators(await repo({ 'composer.json': JSON.stringify({ scripts: { test: 'phpunit' } }) }))).toEqual([{ id: 'test', command: 'composer test' }]);
    expect(await detectValidators(await repo({ 'composer.json': '{}' }))).toEqual([]);
    expect(await detectValidators(await repo({ 'pom.xml': '<project/>' }))).toEqual([
      { id: 'test', command: 'mvn test' },
      { id: 'build', command: 'mvn package -DskipTests' },
    ]);
    const gradle = await repo({ 'build.gradle': '', gradlew: '', 'gradlew.bat': '' });
    expect(detectLanguageValidators(gradle, 'java', 'linux').map((v) => v.command)).toEqual(['./gradlew test', './gradlew build -x test']);
    expect(detectLanguageValidators(gradle, 'java', 'win32').map((v) => v.command)).toEqual(['gradlew.bat test', 'gradlew.bat build -x test']);
  });

  it('runValidators runs a Python command unchanged', async () => {
    const seen: string[] = [];
    const exec: ExecFn = async (command) => {
      seen.push(command);
      return { exitCode: 0, output: '3 passed' };
    };
    const results = await runValidators([{ id: 'test', command: 'python -m pytest -q' }], { cwd: '.', exec });
    expect(seen).toEqual(['python -m pytest -q']);
    expect(results[0]).toMatchObject({ passed: true, output: '3 passed' });
  });
});

describe('Language config key and default tools', () => {
  it('Go defaults', async () => {
    const config = await loadConfig(await repo({ 'go.mod': 'module x\n' }));
    expect(config.projectLanguage).toBe('go');
    expect(config.allowedTools).toContain('Bash(go test *)');
    expect(config.allowedTools).not.toContain('Bash(npm run *)');
    expect(configWarnings(config)).toEqual([]);
  });

  it('no default list grants unrestricted shell; Node keeps the old list exactly', () => {
    for (const lang of [...LANGUAGES, 'unknown' as const]) {
      for (const tool of defaultAllowedTools(lang)) expect(tool).not.toMatch(/^Bash(\(\s*\*\s*\))?$/);
    }
    expect(defaultAllowedTools('node')).toEqual(['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(npm run *)', 'Bash(npm test*)', 'Bash(npx vitest *)', 'Bash(node --test*)']);
    expect(configWarnings(mergeConfig({ allowedTools: ['Read', 'Bash'] }, [], 'python'))).toHaveLength(1);
  });

  it('Override wins (and manual validators still win over everything)', async () => {
    const dir = await repo({ 'package.json': JSON.stringify({ scripts: { test: 'x' } }), '.ralph/config.json': '{"language": "python"}' });
    const config = await loadConfig(dir);
    expect(config.projectLanguage).toBe('python');
    expect(config.language).toBe('python');
    expect(config.validators).toEqual([{ id: 'test', command: 'python -m unittest' }]);
    expect(config.allowedTools).toContain('Bash(python -m pytest *)');
    await writeTree(dir, { '.ralph/config.json': '{"language": "python", "validators": [{"id": "t", "command": "make test"}]}' });
    expect((await loadConfig(dir)).validators).toEqual([{ id: 't', command: 'make test' }]);
  });

  it('Invalid language', async () => {
    await expect(loadConfig(await repo({ '.ralph/config.json': '{"language": "cobol"}' }))).rejects.toThrow(/language/);
    await expect(writeConfig(await repo({}), { language: 'unknown' })).rejects.toThrow(/language/);
    await expect(writeConfig(await repo({}), { language: 'go' })).resolves.toBeUndefined();
  });
});

describe('Prompt line and messages', () => {
  it('names the tools of the validators', () => {
    expect(toolName('python -m pytest -q')).toBe('pytest');
    expect(toolName('go test ./...')).toBe('go test');
    expect(toolName('npm run test')).toBe('npm run test');
    expect(toolName('vendor/bin/phpunit')).toBe('phpunit');
    expect(toolName('ruff check .')).toBe('ruff check');
    expect(languagePromptLine('python', [{ id: 'test', command: 'python -m pytest -q' }, { id: 'lint', command: 'ruff check .' }])).toBe(
      'Project language: Python. Use pytest, ruff check as configured.',
    );
    expect(languagePromptLine('unknown', [])).toBeUndefined();
  });

  it('No validators message names the language', () => {
    expect(noValidatorsMessage('python')).toMatch(/^No validators found for Python: add a pytest config/);
    expect(noValidatorsMessage('python')).toContain('"validators" in .ralph/config.json');
    expect(noValidatorsMessage('unknown')).toMatch(/^No validators found: /);
  });
});
