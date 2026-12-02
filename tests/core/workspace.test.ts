import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { initOpenSpec, listChanges, openWorkspace } from '../../src/core/workspace.js';
import { tempDir, writeTree } from './helpers.js';

describe('openWorkspace', () => {
  it('Existing OpenSpec repo: lists changes with tasks.md, sorted', async () => {
    const dir = await tempDir();
    await writeTree(dir, {
      'openspec/changes/b-change/tasks.md': '- [ ] 1.1 B',
      'openspec/changes/a-change/tasks.md': '- [ ] 1.1 A',
      'openspec/changes/no-tasks/proposal.md': '# nope',
    });
    const ws = await openWorkspace(dir);
    expect(ws.hasOpenSpec).toBe(true);
    expect(ws.changes).toEqual(['a-change', 'b-change']);
    expect(ws.root).toBe(path.resolve(dir));
  });

  it('Plain repo: no OpenSpec, no changes', async () => {
    const dir = await tempDir();
    await writeTree(dir, { 'package.json': '{"scripts":{"test":"vitest"}}' });
    const ws = await openWorkspace(dir);
    expect(ws.hasOpenSpec).toBe(false);
    expect(ws.changes).toEqual([]);
    expect(ws.config.validators).toEqual([{ id: 'test', command: 'npm run test' }]);
  });

  it('Bad path: rejects with "not a directory"', async () => {
    const dir = await tempDir();
    await expect(openWorkspace(path.join(dir, 'missing'))).rejects.toThrow(/not a directory/);
    await writeTree(dir, { 'file.txt': 'x' });
    await expect(openWorkspace(path.join(dir, 'file.txt'))).rejects.toThrow(/not a directory/);
  });

  it('listChanges returns [] without openspec/changes', async () => {
    expect(await listChanges(await tempDir())).toEqual([]);
  });
});

describe('initOpenSpec', () => {
  it('Init on plain repo: creates folders and project.md, leaves source alone', async () => {
    const dir = await tempDir();
    await writeTree(dir, { 'src/index.ts': 'export const x = 1;\r\n' });
    const before = await readFile(path.join(dir, 'src/index.ts'));
    await initOpenSpec(dir);
    for (const sub of ['specs', 'changes', 'archive']) {
      expect((await stat(path.join(dir, 'openspec', sub))).isDirectory()).toBe(true);
    }
    expect((await readFile(path.join(dir, 'openspec/project.md'), 'utf8')).length).toBeGreaterThan(0);
    expect((await readFile(path.join(dir, 'src/index.ts'))).equals(before)).toBe(true);
    expect((await openWorkspace(dir)).hasOpenSpec).toBe(true);
  });

  it('Init keeps existing project.md', async () => {
    const dir = await tempDir();
    await writeTree(dir, { 'openspec/project.md': 'custom' });
    await initOpenSpec(dir);
    expect(await readFile(path.join(dir, 'openspec/project.md'), 'utf8')).toBe('custom');
  });

  it('is idempotent', async () => {
    const dir = await tempDir();
    await initOpenSpec(dir);
    await expect(initOpenSpec(dir)).resolves.toBeUndefined();
  });
});
