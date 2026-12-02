import { describe, expect, it } from 'vitest';
import { listSpecs, readSpec } from '../../src/core/spec-index.js';
import { tempDir, writeTree } from './helpers.js';

const API = [
  '# api Specification',
  '',
  '## Purpose',
  'HTTP API',
  '',
  '## Requirements',
  '',
  '### Requirement: Local-only server',
  'text',
  '',
  '#### Scenario: Foreign host rejected',
  '- **WHEN** x',
  '',
  '### Requirement: Run endpoints',
  '#### Scenario: Invalid mode',
  '#### Scenario: One run at a time',
  '#### Scenario: Events streamed',
].join('\r\n');

describe('Spec index', () => {
  it('Index of a spec', async () => {
    const root = await tempDir('ralph-specs-');
    await writeTree(root, { 'openspec/specs/api/spec.md': API, 'openspec/specs/zeta/spec.md': '### Requirement: Z\n#### Scenario: z\n', 'openspec/specs/empty/readme.txt': 'x' });
    const list = await listSpecs(root);
    expect(list).toEqual([
      { domain: 'api', purpose: 'HTTP API', requirementCount: 2, scenarioCount: 4 },
      { domain: 'zeta', requirementCount: 1, scenarioCount: 1 },
    ]);
    const api = await readSpec(root, 'api');
    expect(api.requirements[1]).toEqual({ name: 'Run endpoints', scenarios: ['Invalid mode', 'One run at a time', 'Events streamed'] });
    expect(api.content).toBe(API);
  });

  it('No specs folder', async () => {
    expect(await listSpecs(await tempDir())).toEqual([]);
  });

  it('Unsafe domain', async () => {
    const root = await tempDir();
    await expect(readSpec(root, '../../package.json')).rejects.toThrow(/not found/);
    await expect(readSpec(root, 'nope')).rejects.toThrow(/not found/);
  });

  it("indexes this repo's own specs", async () => {
    const list = await listSpecs(process.cwd());
    expect(list.length).toBeGreaterThanOrEqual(7);
    expect(list.every((s) => s.requirementCount > 0 && s.scenarioCount >= s.requirementCount)).toBe(true);
  });
});
