import { beforeAll, describe, expect, it } from 'vitest';
import { mergeConfig } from '../../src/core/config.js';
import { createGit } from '../../src/core/git.js';
import { createRunner } from '../../src/core/runner.js';
import { fakeSpawnClaude, resultLine } from '../fakes/fake-claude.js';
import { git, gitAvailable, initRepo, isolateGitConfig } from './git-helpers.js';
import { writeTree } from './helpers.js';

/**
 * Regression (found by the e2e tests): with `.ralph/` in .gitignore, `git add -A -- . :(exclude).ralph`
 * fails ("The following paths are ignored…"), which made every task commit fail.
 */
describe.skipIf(!gitAvailable)('.ralph/ in .gitignore', () => {
  beforeAll(isolateGitConfig);

  it('commits tasks and stages changes', async () => {
    const root = await initRepo({
      '.gitignore': '.ralph/\n',
      'openspec/changes/demo/tasks.md': '- [ ] 1.1 A\n',
      'openspec/changes/demo/proposal.md': '# P',
    });
    await writeTree(root, { '.ralph/config.json': '{}' });
    const claude = fakeSpawnClaude({ lines: [resultLine(0.1)], onSpawn: (_a, cwd) => writeTree(cwd, { 'src/a.txt': 'x' }) });
    const run = createRunner({ root, config: mergeConfig({ validators: [] }, []), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { spawnClaude: claude.spawnClaude } });
    expect(await run.start()).toBe('completed');
    expect(git(root, 'log', '-1', '--format=%s')).toBe('ralph: 1.1 A');
    expect(git(root, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual(['openspec/changes/demo/tasks.md', 'src/a.txt']);

    await writeTree(root, { 'b.txt': 'b' });
    const g = createGit(root);
    await g.addAll();
    expect(await g.addDryRun()).toEqual([]);
    expect(git(root, 'diff', '--cached', '--name-only')).toBe('b.txt');
  });
});
