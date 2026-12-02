import { describe, expect, it } from 'vitest';
import { buildImplementPrompt, buildPlanPrompt } from '../../src/core/prompts.js';

const validators = [
  { id: 'typecheck', command: 'npm run typecheck' },
  { id: 'test', command: 'npm run test' },
];
const task = { id: '2.1', title: 'Workspace', body: '  - **Implementation:** use fs/promises.' };

describe('Prompt contents', () => {
  it('First attempt', () => {
    const prompt = buildImplementPrompt({
      change: 'build-it',
      task,
      specPaths: ['openspec/changes/build-it/proposal.md', 'openspec/changes/build-it/specs/workspace/spec.md'],
      validators,
    });
    expect(prompt).toContain('2.1');
    expect(prompt).toContain('use fs/promises.');
    expect(prompt).toContain('build-it');
    expect(prompt).toContain('openspec/changes/build-it/proposal.md');
    expect(prompt).toContain('openspec/changes/build-it/specs/workspace/spec.md');
    expect(prompt).toContain('Do NOT edit checkboxes in tasks.md');
    for (const v of validators) expect(prompt).toContain(v.command);
    expect(prompt).not.toContain('Previous attempt failed');
    expect(prompt).not.toContain('Reviewer note');
  });

  it('Reviewer note', () => {
    const prompt = buildImplementPrompt({ change: 'c', task, specPaths: [], validators, reviewerNote: 'use a Map' });
    expect(prompt).toContain('## Reviewer note');
    expect(prompt).toContain('use a Map');
  });

  it('Retry includes failures (last 4000 chars)', () => {
    const longOutput = `${'x'.repeat(10_000)}START-OF-TAIL${'y'.repeat(3900)}\nExpected 3, got 2`;
    const prompt = buildImplementPrompt({
      change: 'build-it',
      task,
      specPaths: [],
      validators,
      previousFailure: [{ id: 'test', command: 'npm run test', output: longOutput }],
    });
    expect(prompt).toContain('Previous attempt failed');
    expect(prompt).toContain('test');
    expect(prompt).toContain('Expected 3, got 2');
    expect(prompt).not.toContain('x'.repeat(200));
    expect(prompt.length).toBeLessThan(6000);
  });
});

describe('buildPlanPrompt', () => {
  it('embeds procedure, idea, project.md and the task line format', () => {
    const prompt = buildPlanPrompt({ idea: 'add dark mode', projectMd: '# My project' });
    expect(prompt).toContain('add dark mode');
    expect(prompt).toContain('# My project');
    expect(prompt).toContain('- [ ] N.N Title');
    expect(prompt).toContain('#### Scenario:');
  });

  it('Plan prompt asks for scheduling hints, with an example', () => {
    const prompt = buildPlanPrompt({ idea: 'x' });
    expect(prompt).toContain('**Files:**');
    expect(prompt).toContain('**After:**');
    expect(prompt).toMatch(/- \[ \] 1\.2 [^\n]+\n(?:\s+- \*\*[^\n]+\n)*\s+- \*\*Files:\*\*[^\n]+\n\s+- \*\*After:\*\* 1\.1/);
  });

  it('works without project.md', () => {
    expect(buildPlanPrompt({ idea: 'x' })).not.toContain('## openspec/project.md');
  });
});
