import { describe, expect, it } from 'vitest';
import { isValidModelId, loadConfig } from '../../src/core/config.js';
import { launchCommand } from '../../src/core/launch.js';
import { tempDir, writeTree } from './helpers.js';

describe('Launch commands', () => {
  it('Windows terminal choice', () => {
    expect(launchCommand('terminal', { platform: 'win32', hasWindowsTerminal: true })).toEqual({ command: 'wt.exe', args: ['-d', '.'], shell: false });
    expect(launchCommand('terminal', { platform: 'win32', hasWindowsTerminal: false })).toEqual({ command: 'cmd.exe', args: ['/c', 'start', '""', 'cmd.exe'], shell: false });
  });

  it('Editor and folder', () => {
    expect(launchCommand('editor', { platform: 'darwin', editor: 'cursor' })).toMatchObject({ command: 'cursor', args: ['.'] });
    expect(launchCommand('folder', { platform: 'linux' })).toMatchObject({ command: 'xdg-open', args: ['.'] });
    expect(launchCommand('editor', { platform: 'win32' })).toMatchObject({ command: 'cmd.exe', args: ['/c', 'code', '.'] });
    expect(launchCommand('terminal', { platform: 'darwin' })).toMatchObject({ command: 'open', args: ['-a', 'Terminal', '.'] });
  });

  it('never puts a path in the command line', () => {
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      for (const target of ['terminal', 'editor', 'folder'] as const) {
        const cmd = launchCommand(target, { platform });
        // Switches like cmd.exe's "/c" are fine; backslashes or drive colons would mean a path slipped in.
        expect([cmd.command, ...cmd.args].some((a) => /[\\:]/.test(a))).toBe(false);
      }
    }
  });

  it('Unsafe editor refused', () => {
    expect(() => launchCommand('editor', { platform: 'linux', editor: 'code; rm -rf ~' })).toThrow(/editor/);
  });
});

describe('Editor setting', () => {
  it('Bad editor in config', async () => {
    const dir = await tempDir();
    await writeTree(dir, { '.ralph/config.json': '{"editor": "code && calc"}' });
    await expect(loadConfig(dir)).rejects.toThrow(/editor/);
  });

  it('defaults to code and accepts plain names', async () => {
    const dir = await tempDir();
    expect((await loadConfig(dir)).editor).toBe('code');
    await writeTree(dir, { '.ralph/config.json': '{"editor": "cursor"}' });
    expect((await loadConfig(dir)).editor).toBe('cursor');
  });
});

describe('isValidModelId', () => {
  it('accepts aliases and full ids, rejects shell text', () => {
    for (const ok of ['opus', 'sonnet', 'haiku', 'claude-opus-5-5', 'sonnet[1m]', 'us.anthropic.claude-x:0']) expect(isValidModelId(ok)).toBe(true);
    for (const bad of ['', 'opus; rm -rf /', 'a b', 42, 'x'.repeat(101)]) expect(isValidModelId(bad)).toBe(false);
  });
});
