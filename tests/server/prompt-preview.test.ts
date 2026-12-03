import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { fakeSpawnClaude, resultLine } from '../fakes/fake-claude.js';
import { tempDir, writeTree } from '../core/helpers.js';

const BASE = 'http://127.0.0.1:4317';
const WAIT = { timeout: 15_000, interval: 20 };

async function client() {
  const root = await tempDir('ralph-preview-');
  await writeTree(root, {
    'openspec/project.md': '# Project\nUse TypeScript.',
    'openspec/changes/demo/tasks.md': '## 1. S\n- [x] 1.1 Done\n- [ ] 1.2 Open one\n  - **Files:** src/a.ts\n',
    'openspec/changes/demo/proposal.md': '# P',
    'openspec/changes/demo/specs/core/spec.md': '# core\n\n## ADDED Requirements\n\n### Requirement: X\nIt MUST x.\n\n#### Scenario: Y\n- **WHEN** y\n- **THEN** z\n',
    'openspec/specs/core/spec.md': '# core\n',
    '.ralph/config.json': JSON.stringify({ validators: [{ id: 'test', command: 'npm run test' }], isolation: 'none' }),
  });
  const claude = fakeSpawnClaude({ lines: [resultLine(0.1)] });
  const app = createApp({ root, recordRecent: false, deps: { spawnClaude: claude.spawnClaude, exec: async () => ({ exitCode: 0, output: '' }) } });
  const post = (p: string, body: unknown) => app.request(`${BASE}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { root, app, post, claude };
}

describe('Prompt preview and extra instructions', () => {
  it('Preview matches the real prompt (implement)', async () => {
    const { app, post, claude } = await client();
    const req = { change: 'demo', taskIds: ['1.1', '1.2'], mode: 'single', extraInstructions: 'prefer small functions' };
    const preview = await post('/api/runs/preview', req);
    expect(preview.status).toBe(200);
    const { prompt, taskId } = (await preview.json()) as { prompt: string; taskId: string };
    expect(taskId).toBe('1.2');
    expect(prompt).toContain('## Extra instructions for this run\nprefer small functions');
    expect((await post('/api/runs', req)).status).toBe(202);
    await vi.waitFor(() => expect(app.state.activeRun).toBeUndefined(), WAIT);
    expect(claude.calls[0]!.args[1]).toBe(prompt);
  });

  it('Preview matches the real prompt (plan)', async () => {
    const { app, post, claude } = await client();
    const { prompt } = (await (await post('/api/plan/preview', { idea: 'Add a cache' })).json()) as { prompt: string };
    expect(prompt).toContain('Use TypeScript.');
    expect((await post('/api/plan', { idea: 'Add a cache' })).status).toBe(202);
    await vi.waitFor(() => expect(app.state.activeRun).toBeUndefined(), WAIT);
    expect(claude.calls[0]!.args[1]).toBe(prompt);
  });

  it('extra instructions are never written to tasks.md, and are validated', async () => {
    const { root, app, post } = await client();
    const before = readFileSync(path.join(root, 'openspec/changes/demo/tasks.md'), 'utf8');
    await post('/api/runs', { change: 'demo', taskIds: ['1.2'], mode: 'single', extraInstructions: 'keep it short' });
    await vi.waitFor(() => expect(app.state.activeRun).toBeUndefined(), WAIT);
    expect(readFileSync(path.join(root, 'openspec/changes/demo/tasks.md'), 'utf8')).not.toContain('keep it short');
    expect(before).not.toContain('keep it short');
    expect((await post('/api/runs', { change: 'demo', taskIds: ['1.2'], mode: 'single', extraInstructions: 'x'.repeat(4001) })).status).toBe(400);
    expect((await post('/api/runs/preview', { change: 'demo', taskIds: ['1.2'], extraInstructions: 5 })).status).toBe(400);
    expect((await post('/api/runs/preview', { change: 'demo', taskIds: ['1.1'] })).status).toBe(400); // only a done task
  });

  it('Archive preview writes nothing', async () => {
    const { root, post } = await client();
    const snapshot = (dir: string) => readdirSync(dir, { recursive: true }).map(String).sort();
    const specsBefore = readFileSync(path.join(root, 'openspec/specs/core/spec.md'), 'utf8');
    const changeBefore = snapshot(path.join(root, 'openspec/changes/demo'));
    const res = await post('/api/changes/demo/archive/preview', {});
    expect(res.status).toBe(200);
    expect(((await res.json()) as { log: string[] }).log).toContain('core: ADDED X');
    expect(readFileSync(path.join(root, 'openspec/specs/core/spec.md'), 'utf8')).toBe(specsBefore);
    expect(snapshot(path.join(root, 'openspec/changes/demo'))).toEqual(changeBefore);
    expect((await post('/api/changes/nope/archive/preview', {})).status).toBe(404);
  });
});
