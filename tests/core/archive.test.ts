import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { annotateOpenTasks, ArchiveError, computeSpecMerge, unbold } from '../../src/core/archive.js';
import { parseSpec } from '../../src/core/spec-index.js';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { beforeAll } from 'vitest';
import { mergeConfig } from '../../src/core/config.js';
import { ArchiveRun } from '../../src/core/runs.js';
import type { ExecFn } from '../../src/core/validators.js';
import { git, gitAvailable, initRepo, isolateGitConfig, status } from './git-helpers.js';
import { tempDir, writeTree } from './helpers.js';

const SPEC = [
  '# demo Specification',
  '',
  '## Purpose',
  'Demo.',
  '',
  '## Requirements',
  '',
  '### Requirement: A',
  'A text.',
  '',
  '#### Scenario: a',
  '- **WHEN** a',
  '',
  '### Requirement: B',
  'Old B.',
  '',
  '#### Scenario: b',
  '- **THEN** old',
  '',
  '### Requirement: C',
  'C text.',
  '',
  '#### Scenario: c',
  '- **THEN** c',
  '',
].join('\n');

const DELTA = [
  '# demo (delta)',
  '',
  '## ADDED Requirements',
  '',
  '### Requirement: D',
  'D text.',
  '',
  '#### Scenario: d',
  '- **WHEN** d',
  '',
  '## MODIFIED Requirements',
  '',
  '### Requirement: B',
  'B with **new text**.',
  '',
  '#### Scenario: b',
  '- **GIVEN** x',
  '- **THEN** **bold** result',
  '',
  '## REMOVED Requirements',
  '',
  '### Requirement: C',
  '',
].join('\n');

const opts = { change: 'chg', date: '2026-12-02' };

describe('Spec delta merge', () => {
  it('Added, modified and removed', () => {
    const { files, log } = computeSpecMerge(new Map([['demo', SPEC]]), new Map([['demo', DELTA]]), opts);
    const out = files.get('demo')!;
    expect(parseSpec('demo', out).requirements.map((r) => r.name)).toEqual(['A', 'B', 'D']);
    expect(out).toContain('B with new text.');
    expect(out).toContain('- **GIVEN** x');
    expect(out).toContain('- **THEN** bold result');
    expect(out).not.toContain('C text.');
    expect(out).toContain('## Purpose\nDemo.');
    expect(log).toEqual(['demo: MODIFIED B', 'demo: REMOVED C', 'demo: ADDED D']);
  });

  it('New domain', () => {
    const { files } = computeSpecMerge(new Map(), new Map([['billing', '## ADDED Requirements\n\n### Requirement: Pay\nx\n\n#### Scenario: p\n- **WHEN** y\n']]), opts);
    const out = files.get('billing')!;
    expect(out.startsWith('# billing Specification')).toBe(true);
    expect(out).toMatch(/## Requirements\n\n### Requirement: Pay/);
    expect(out).toContain('## Purpose');
  });

  it('Missing target aborts everything (merge half)', () => {
    const deltas = new Map([
      ['demo', DELTA],
      ['zzz', '## MODIFIED Requirements\n\n### Requirement: Nope\nx\n'],
    ]);
    expect(() => computeSpecMerge(new Map([['demo', SPEC], ['zzz', SPEC]]), deltas, opts)).toThrow(ArchiveError);
    expect(() => computeSpecMerge(new Map([['demo', SPEC], ['zzz', SPEC]]), deltas, opts)).toThrow(/zzz.*Nope/);
    expect(() => computeSpecMerge(new Map(), new Map([['x', '## REMOVED Requirements\n\n### Requirement: A\n']]), opts)).toThrow(/does not exist/);
    expect(() => computeSpecMerge(new Map([['demo', SPEC]]), new Map([['demo', '## ADDED Requirements\n\n### Requirement: A\nx\n']]), opts)).toThrow(/already exists/);
  });

  it('unbold keeps scenario keywords', () => {
    expect(unbold('- **GIVEN** a **b** - **AND** c **WHEN**')).toBe('- **GIVEN** a b - **AND** c **WHEN**');
  });

  it('keeps CRLF input working', () => {
    const { files } = computeSpecMerge(new Map([['demo', SPEC.replace(/\n/g, '\r\n')]]), new Map([['demo', DELTA.replace(/\n/g, '\r\n')]]), opts);
    expect(parseSpec('demo', files.get('demo')!).requirements.map((r) => r.name)).toEqual(['A', 'B', 'D']);
  });
});

describe('annotateOpenTasks', () => {
  it('adds the status line after the task body, keeping CRLF', () => {
    const md = '## 9\r\n- [x] 1.1 Done\r\n- [ ] 9.1 Dogfood\r\n  - **Test plan:** do it\r\n\r\n## 10\r\n';
    const out = annotateOpenTasks(md, ['9.1'], '2026-12-02');
    expect(out).toBe('## 9\r\n- [x] 1.1 Done\r\n- [ ] 9.1 Dogfood\r\n  - **Test plan:** do it\r\n  - **Status at archive (2026-12-02):** not done (allowed at archive).\r\n\r\n## 10\r\n');
  });
});

// Regression: re-run the real add-review-and-undo archive on the specs as they were before it.
const repoRoot = process.cwd();
const hasHistory = gitAvailable && (() => {
  try {
    execFileSync('git', ['cat-file', '-e', 'a542934:openspec/specs/api/spec.md'], { cwd: repoRoot, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasHistory)('Regression: add-review-and-undo archive', () => {
  it('reproduces the requirement and scenario structure of today\'s specs', () => {
    const deltaDir = path.join(repoRoot, 'openspec', 'archive', 'add-review-and-undo', 'specs');
    const deltas = new Map(readdirSync(deltaDir).map((d) => [d, readFileSync(path.join(deltaDir, d, 'spec.md'), 'utf8')] as const));
    const before = new Map<string, string | undefined>();
    for (const d of deltas.keys()) {
      try {
        before.set(d, execFileSync('git', ['show', `a542934:openspec/specs/${d}/spec.md`], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
      } catch {
        before.set(d, undefined);
      }
    }
    const { files } = computeSpecMerge(before, deltas, { change: 'add-review-and-undo', date: '2026-12-02' });
    for (const d of ['api', 'runner', 'ui', 'workspace', 'isolation', 'review']) {
      const merged = parseSpec(d, files.get(d)!);
      const today = parseSpec(d, readFileSync(path.join(repoRoot, 'openspec', 'specs', d, 'spec.md'), 'utf8'));
      // The developer-hub change may add requirements later; compare the ones that existed after the review archive.
      const names = today.requirements.map((r) => r.name);
      expect(merged.requirements.map((r) => r.name)).toEqual(names.slice(0, merged.requirements.length));
      // Later MODIFIED deltas (e.g. token-quick-wins) may append scenarios; the earlier ones must stay, in order.
      merged.requirements.forEach((req, i) => {
        const now = today.requirements[i]!;
        expect(now.scenarios.slice(0, req.scenarios.length)).toEqual(req.scenarios);
      });
    }
    expect(files.get('runner')).toContain('- **GIVEN** default config with `isolation: "none"`');
  });
});

const SPEC_FILE = 'openspec/specs/demo/spec.md';
const config = mergeConfig({ validators: [{ id: 'test', command: 't' }] }, []);
const pass: ExecFn = async () => ({ exitCode: 0, output: 'ok' });
const failExec: ExecFn = async () => ({ exitCode: 1, output: 'FAIL' });
const ADD_DELTA = '## ADDED Requirements\n\n### Requirement: New thing\nIt MUST work.\n\n#### Scenario: works\n- **THEN** it works\n';

async function changeRepo(tasks: string, useGit: boolean, extraSpecs: Record<string, string> = {}): Promise<string> {
  const files = {
    [SPEC_FILE]: SPEC,
    'openspec/changes/demo/proposal.md': '# P',
    'openspec/changes/demo/tasks.md': tasks,
    'openspec/changes/demo/specs/demo/spec.md': ADD_DELTA,
    ...extraSpecs,
  };
  if (useGit) return initRepo(files);
  const dir = await tempDir('ralph-archive-');
  await writeTree(dir, files);
  return dir;
}

const read = (root: string, rel: string) => readFile(path.join(root, ...rel.split('/')), 'utf8');

describe.skipIf(!gitAvailable)('Archive run (git)', () => {
  beforeAll(isolateGitConfig);

  it('Archive a finished change: specs merged, folder moved, nothing committed', async () => {
    const root = await changeRepo('- [x] 1.1 Done\n', true);
    const head = git(root, 'rev-parse', 'HEAD');
    const run = new ArchiveRun({ root, config, change: 'demo', deps: { exec: pass, now: () => new Date(2026, 11, 2, 12).getTime() } });
    expect(await run.start()).toBe('completed');
    expect(existsSync(path.join(root, 'openspec/changes/demo'))).toBe(false);
    expect(existsSync(path.join(root, 'openspec/archive/demo/tasks.md'))).toBe(true);
    expect(await read(root, SPEC_FILE)).toContain('### Requirement: New thing');
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
    expect(status(root)).not.toBe('');
    expect(run.events.some((e) => e.type === 'log' && e.text === 'demo: ADDED New thing')).toBe(true);
  });
});

describe('Archive run', () => {
  it('Open tasks block archive', async () => {
    const root = await changeRepo('- [x] 1.1 Done\n- [ ] 9.1 Dogfood\n', false);
    const run = new ArchiveRun({ root, config, change: 'demo', deps: { exec: pass } });
    expect(await run.start()).toBe('failed');
    expect(run.events.at(-1)).toMatchObject({ type: 'run_finished', status: 'failed', error: expect.stringContaining('9.1') });
    expect(existsSync(path.join(root, 'openspec/changes/demo/tasks.md'))).toBe(true);
    expect(await read(root, SPEC_FILE)).toBe(SPEC);
  });

  it('Allowed open task is recorded under its block', async () => {
    const root = await changeRepo('- [x] 1.1 Done\n- [ ] 9.1 Dogfood\n  - **Test plan:** try it\n', false);
    const run = new ArchiveRun({ root, config, change: 'demo', allowOpen: ['9.1'], deps: { exec: pass, now: () => new Date(2026, 11, 2, 12).getTime() } });
    expect(await run.start()).toBe('completed');
    expect(await read(root, 'openspec/archive/demo/tasks.md')).toBe(
      '- [x] 1.1 Done\n- [ ] 9.1 Dogfood\n  - **Test plan:** try it\n  - **Status at archive (2026-12-02):** not done (allowed at archive).\n',
    );
  });

  it('Failing validators block archive', async () => {
    const root = await changeRepo('- [x] 1.1 Done\n', false);
    const run = new ArchiveRun({ root, config, change: 'demo', deps: { exec: failExec } });
    expect(await run.start()).toBe('failed');
    expect(existsSync(path.join(root, 'openspec/changes/demo'))).toBe(true);
    expect(await read(root, SPEC_FILE)).toBe(SPEC);
  });

  it('Missing target aborts everything (run half): no spec or folder changed', async () => {
    const root = await changeRepo('- [x] 1.1 Done\n', false, {
      'openspec/specs/zzz/spec.md': SPEC,
      'openspec/changes/demo/specs/zzz/spec.md': '## MODIFIED Requirements\n\n### Requirement: Nope\nx\n',
    });
    const run = new ArchiveRun({ root, config, change: 'demo', deps: { exec: pass } });
    expect(await run.start()).toBe('failed');
    expect(run.events.at(-1)).toMatchObject({ error: expect.stringMatching(/zzz.*Nope/) });
    expect(await read(root, SPEC_FILE)).toBe(SPEC);
    expect(await read(root, 'openspec/specs/zzz/spec.md')).toBe(SPEC);
    expect(existsSync(path.join(root, 'openspec/changes/demo'))).toBe(true);
  });

  it('refuses when the archive destination exists', async () => {
    const root = await changeRepo('- [x] 1.1 Done\n', false, { 'openspec/archive/demo/tasks.md': 'old' });
    const run = new ArchiveRun({ root, config, change: 'demo', deps: { exec: pass } });
    expect(await run.start()).toBe('failed');
    expect(run.events.at(-1)).toMatchObject({ error: expect.stringContaining('already exists') });
  });
});
