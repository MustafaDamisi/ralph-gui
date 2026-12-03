import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildImplementPrompt } from '../../src/core/prompts.js';
import type { ExecFn } from '../../src/core/validators.js';
import { applyWorktreeSetup, createTaskWorktree, removeTaskWorktree } from '../../src/core/worktree.js';
import { git, gitAvailable, initRepo, isolateGitConfig } from './git-helpers.js';
import { tempDir } from './helpers.js';

const noExec: ExecFn = async () => ({ exitCode: 0, output: '' });

beforeEach(async () => {
  process.env.RALPH_GUI_HOME = await tempDir('ralph-home-');
});

describe.skipIf(!gitAvailable)('Worktree setup per language', () => {
  beforeAll(isolateGitConfig);

  async function worktreeOf(files: Record<string, string>) {
    const root = await initRepo({ '.gitignore': 'node_modules/\n.venv/\n', ...files });
    mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), 'x');
    mkdirSync(path.join(root, '.venv'), { recursive: true });
    const wt = await createTaskWorktree({ root, runId: 'r1', taskId: '1.1', commit: git(root, 'rev-parse', 'HEAD'), setup: 'none', exec: noExec });
    return { root, wt };
  }

  it('Nothing linked for Python', async () => {
    const { root, wt } = await worktreeOf({ 'pyproject.toml': '' });
    const note = await applyWorktreeSetup(root, wt, 'link', noExec, undefined, 'python');
    expect(note).toContain('.venv');
    expect(existsSync(path.join(wt.cwd, '.venv'))).toBe(false);
    expect(existsSync(path.join(wt.cwd, 'node_modules'))).toBe(false);
    await removeTaskWorktree(root, wt.dir);
  });

  it('Go, Rust, PHP and Java link nothing either', async () => {
    for (const language of ['go', 'rust', 'php', 'java'] as const) {
      const { root, wt } = await worktreeOf({});
      expect(await applyWorktreeSetup(root, wt, 'link', noExec, undefined, language)).toMatch(/link nothing/);
      expect(existsSync(path.join(wt.cwd, 'node_modules'))).toBe(false);
      await removeTaskWorktree(root, wt.dir);
    }
  });

  it('Node still links node_modules', async () => {
    const { root, wt } = await worktreeOf({ 'package.json': '{}' });
    expect(await applyWorktreeSetup(root, wt, 'link', noExec, undefined, 'node')).toBeUndefined();
    expect(existsSync(path.join(wt.cwd, 'node_modules', 'pkg', 'index.js'))).toBe(true);
    await removeTaskWorktree(root, wt.dir);
    expect(existsSync(path.join(root, 'node_modules', 'pkg', 'index.js'))).toBe(true);
  });

  it('a custom setup command still runs, whatever the language', async () => {
    const { root, wt } = await worktreeOf({ 'pyproject.toml': '' });
    const ran: Array<{ command: string; cwd: string }> = [];
    const exec: ExecFn = async (command, { cwd }) => {
      ran.push({ command, cwd });
      return { exitCode: 0, output: '' };
    };
    expect(await applyWorktreeSetup(root, wt, 'pip install -e .', exec, undefined, 'python')).toBeUndefined();
    expect(ran).toEqual([{ command: 'pip install -e .', cwd: wt.cwd }]);
    await removeTaskWorktree(root, wt.dir);
  });
});

describe('Prompt line', () => {
  it('names the project language exactly once', () => {
    const prompt = buildImplementPrompt({
      change: 'demo',
      task: { id: '1.1', title: 'Add a handler', body: '  - **Files:** main.go' },
      specPaths: [],
      validators: [
        { id: 'test', command: 'go test ./...' },
        { id: 'lint', command: 'go vet ./...' },
      ],
      language: 'go',
    });
    expect(prompt.split('Project language: Go.').length - 1).toBe(1);
    expect(prompt).toContain('Project language: Go. Use go test, go vet as configured.');
    expect(prompt.indexOf('Project language')).toBeGreaterThan(prompt.indexOf('## Task 1.1'));
    expect(buildImplementPrompt({ change: 'demo', task: { id: '1.1', title: 'x', body: '' }, specPaths: [], validators: [] })).not.toContain('Project language');
  });
});
