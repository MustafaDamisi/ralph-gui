import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_CONFIG, configWarnings, detectValidators, loadConfig, writeConfig } from '../../src/core/config.js';
import { tempDir, writeTree } from './helpers.js';

describe('loadConfig', () => {
  it('Defaults without config', async () => {
    const config = await loadConfig(await tempDir());
    expect(config.maxAttemptsPerTask).toBe(3);
    expect(config.failFastValidators).toBe(true);
    expect(config.runBudgetUsd).toBe(5);
    expect(config.checkpointCommits).toBe(false);
    expect(config.model).toBeUndefined();
    expect(config.isolation).toBe('branch');
    expect(config.allowedTools).toContain('Edit');
    expect(config.allowedTools).toContain('Bash(npm run *)');
    expect(config.allowedTools).toEqual([
      'Read',
      'Edit',
      'Write',
      'Glob',
      'Grep',
      'Bash(npm run *)',
      'Bash(npm test*)',
      'Bash(npx vitest *)',
      'Bash(node --test*)',
    ]);
  });

  it('Override: shallow merge over defaults', async () => {
    const dir = await tempDir();
    await writeTree(dir, { '.ralph/config.json': '{"maxAttemptsPerTask": 2}' });
    const config = await loadConfig(dir);
    expect(config.maxAttemptsPerTask).toBe(2);
    expect(config.runBudgetUsd).toBe(5);
  });

  it('Bypass refused', async () => {
    const dir = await tempDir();
    await writeTree(dir, { '.ralph/config.json': '{"permissionMode": "bypassPermissions"}' });
    await expect(loadConfig(dir)).rejects.toThrow(/bypassPermissions/);
  });

  it('Bad isolation refused', async () => {
    const dir = await tempDir();
    await writeTree(dir, { '.ralph/config.json': '{"isolation": "worktree"}' });
    await expect(loadConfig(dir)).rejects.toThrow(/isolation/);
    await writeTree(dir, { '.ralph/config.json': '{"isolation": "none"}' });
    expect((await loadConfig(dir)).isolation).toBe('none');
  });

  it('Commit model: optional, validated', async () => {
    const dir = await tempDir();
    expect((await loadConfig(dir)).commitModel).toBeUndefined();
    await writeTree(dir, { '.ralph/config.json': '{"commitModel": "haiku"}' });
    expect((await loadConfig(dir)).commitModel).toBe('haiku');
    await writeTree(dir, { '.ralph/config.json': '{"commitModel": "a b"}' });
    await expect(loadConfig(dir)).rejects.toThrow(/commitModel/);
  });

  it('Bad fail-fast value refused', async () => {
    const dir = await tempDir();
    await writeTree(dir, { '.ralph/config.json': '{"failFastValidators": "yes"}' });
    await expect(loadConfig(dir)).rejects.toThrow(/failFastValidators/);
    await writeTree(dir, { '.ralph/config.json': '{"failFastValidators": false}' });
    expect((await loadConfig(dir)).failFastValidators).toBe(false);
  });

  it('rejects malformed values and invalid JSON', async () => {
    const dir = await tempDir();
    await writeTree(dir, { '.ralph/config.json': '{"runBudgetUsd": -1}' });
    await expect(loadConfig(dir)).rejects.toThrow(/runBudgetUsd/);
    await writeTree(dir, { '.ralph/config.json': '{oops' });
    await expect(loadConfig(dir)).rejects.toThrow(/not valid JSON/);
    await writeTree(dir, { '.ralph/config.json': '{"allowedTools": ["--dangerously-skip-permissions"]}' });
    await expect(loadConfig(dir)).rejects.toThrow(/not allowed/);
  });

  it('uses configured validators instead of detected ones', async () => {
    const dir = await tempDir();
    await writeTree(dir, {
      'package.json': '{"scripts":{"test":"x"}}',
      '.ralph/config.json': '{"validators":[{"id":"unit","command":"make test"}],"model":"sonnet"}',
    });
    const config = await loadConfig(dir);
    expect(config.validators).toEqual([{ id: 'unit', command: 'make test' }]);
    expect(config.model).toBe('sonnet');
  });

  it('does not let callers mutate DEFAULT_CONFIG', async () => {
    const config = await loadConfig(await tempDir());
    config.allowedTools.push('Bash(rm *)');
    expect(DEFAULT_CONFIG.allowedTools).not.toContain('Bash(rm *)');
  });
});

describe('Conflict retry setting', () => {
  it('Default and bounds', async () => {
    const dir = await tempDir();
    expect((await loadConfig(dir)).maxConflictRetries).toBe(3);
    await writeTree(dir, { '.ralph/config.json': '{"maxConflictRetries": 0}' });
    expect((await loadConfig(dir)).maxConflictRetries).toBe(0);
    await writeTree(dir, { '.ralph/config.json': '{"maxConflictRetries": 11}' });
    await expect(loadConfig(dir)).rejects.toThrow(/maxConflictRetries/);
    await writeTree(dir, { '.ralph/config.json': '{"maxConflictRetries": 1.5}' });
    await expect(loadConfig(dir)).rejects.toThrow(/maxConflictRetries/);
  });
});

describe('detectValidators', () => {
  it('Detect from scripts, in typecheck/test/lint/build order', async () => {
    const dir = await tempDir();
    await writeTree(dir, { 'package.json': JSON.stringify({ scripts: { build: 'x', test: 'y' } }) });
    expect(await detectValidators(dir)).toEqual([
      { id: 'test', command: 'npm run test' },
      { id: 'build', command: 'npm run build' },
    ]);
  });

  it('No package.json → []', async () => {
    expect(await detectValidators(await tempDir())).toEqual([]);
  });

  it('All four scripts, in order', async () => {
    const dir = await tempDir();
    await writeTree(dir, {
      'package.json': JSON.stringify({ scripts: { lint: 'a', build: 'b', test: 'c', typecheck: 'd', dev: 'e' } }),
    });
    expect((await detectValidators(dir)).map((v) => v.id)).toEqual(['typecheck', 'test', 'lint', 'build']);
  });
});

describe('Config editing', () => {
  it('Valid values written as given, merged on load', async () => {
    const dir = await tempDir();
    await writeConfig(dir, { maxAttemptsPerTask: 3, isolation: 'none' });
    expect(JSON.parse(await readFile(path.join(dir, '.ralph/config.json'), 'utf8'))).toEqual({ maxAttemptsPerTask: 3, isolation: 'none' });
    const loaded = await loadConfig(dir);
    expect(loaded.runBudgetUsd).toBe(5);
    expect(loaded.maxAttemptsPerTask).toBe(3);
  });

  it('Invalid values rejected, file unchanged', async () => {
    const dir = await tempDir();
    await writeTree(dir, { '.ralph/config.json': '{"runBudgetUsd": 2}' });
    await expect(writeConfig(dir, { permissionMode: 'bypassPermissions' })).rejects.toThrow(/permissionMode/);
    await expect(writeConfig(dir, { runBudgetUsd: -1 })).rejects.toThrow(/runBudgetUsd/);
    await expect(writeConfig(dir, { maxAttempts: 3 })).rejects.toThrow(/maxAttempts/);
    await expect(writeConfig(dir, ['x'])).rejects.toThrow(/object/);
    expect(await readFile(path.join(dir, '.ralph/config.json'), 'utf8')).toBe('{"runBudgetUsd": 2}');
  });

  it('Unrestricted shell warning', () => {
    const warnings = configWarnings({ allowedTools: ['Read', 'Bash'] });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/Bash/);
    expect(warnings[0]).toMatch(/unrestricted/);
    expect(configWarnings({ allowedTools: ['Bash(*)', 'Bash(* *)', 'Bash(npm run *)'] })).toHaveLength(2);
    expect(configWarnings({ allowedTools: [...DEFAULT_CONFIG.allowedTools] })).toEqual([]);
  });
});
