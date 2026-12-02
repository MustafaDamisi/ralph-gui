import { beforeAll, describe, expect, it } from 'vitest';
import { mergeConfig } from '../../src/core/config.js';
import { loadSession } from '../../src/core/review.js';
import { createRunner } from '../../src/core/runner.js';
import type { ExecFn } from '../../src/core/validators.js';
import { fakeSpawnClaude, resultLine, type Script } from '../fakes/fake-claude.js';
import { gitAvailable, initRepo, isolateGitConfig } from './git-helpers.js';
import { tempDir, writeTree } from './helpers.js';

const TASKS = '## 1. S\n- [ ] 1.1 First\n- [ ] 1.2 Second\n';
const FILES = { 'a.txt': 'a\n', 'openspec/changes/demo/tasks.md': TASKS, 'openspec/changes/demo/specs/x/spec.md': '# spec' };
const pass: ExecFn = async () => ({ exitCode: 0, output: 'ok' });

const isReviewer = (args: string[]): boolean => !args.includes('Edit');
const verdict = (v: string, findings: Array<{ severity: string; message: string }> = []) =>
  `Done.\n\`\`\`json\n${JSON.stringify({ verdict: v, summary: 's', findings })}\n\`\`\``;

/** Fake Claude: implementer calls edit a file; reviewer calls answer with `review(n)` (n = reviewer call index). */
function agents(review: (n: number) => string, costs = { implementer: 0.1, reviewer: 0.1 }) {
  let implementerCalls = 0;
  let reviewerCalls = 0;
  const prompts: string[] = [];
  const claude = fakeSpawnClaude((_call, args): Script => {
    if (isReviewer(args)) {
      const n = reviewerCalls++;
      return { lines: [{ type: 'result', total_cost_usd: costs.reviewer, is_error: false, result: review(n) }] };
    }
    implementerCalls++;
    prompts.push(args[1]!);
    return { lines: [resultLine(costs.implementer)], onSpawn: (_a, cwd) => writeTree(cwd, { 'a.txt': `edit ${implementerCalls}\n` }) };
  });
  return { claude, prompts, counts: () => ({ implementer: implementerCalls, reviewer: reviewerCalls }) };
}

function config(overrides: Record<string, unknown>) {
  return mergeConfig({ validators: [{ id: 'test', command: 't' }], ...overrides }, []);
}

describe.skipIf(!gitAvailable)('Reviewer gate', () => {
  beforeAll(isolateGitConfig);

  it('Blocking reviewer causes a retry with its findings', async () => {
    const root = await initRepo(FILES);
    const a = agents((n) => (n === 0 ? verdict('changes_requested', [{ severity: 'high', message: 'missing scenario X' }]) : verdict('approve')));
    const run = createRunner({ root, config: config({ reviewer: 'blocking' }), change: 'demo', taskIds: ['1.1'], mode: 'loop', deps: { spawnClaude: a.claude.spawnClaude, exec: pass } });
    expect(await run.start()).toBe('completed');
    expect(a.counts()).toEqual({ implementer: 2, reviewer: 2 });
    expect(a.prompts[1]).toContain('## Reviewer findings');
    expect(a.prompts[1]).toContain('missing scenario X');
    expect(a.prompts[0]).not.toContain('## Reviewer findings');
    expect(run.getTaskStatus('1.1')).toBe('done');
    const session = await loadSession(root, run.id);
    expect(session.tasks[0]!.review?.verdict).toBe('approve');
    const reviewEvents = run.events.filter((e) => e.type === 'review_result');
    expect(reviewEvents.map((e) => (e.type === 'review_result' ? e.verdict : ''))).toEqual(['changes_requested', 'approve']);
  });

  it('reviewer gets a read-only diff of the task', async () => {
    const root = await initRepo(FILES);
    const a = agents(() => verdict('approve'));
    const run = createRunner({ root, config: config({ reviewer: 'advisory', reviewerModel: 'haiku' }), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { spawnClaude: a.claude.spawnClaude, exec: pass } });
    await run.start();
    const reviewerArgs = a.claude.calls.find((c) => isReviewer(c.args))!.args;
    expect(reviewerArgs[reviewerArgs.indexOf('--model') + 1]).toBe('haiku');
    expect(reviewerArgs[1]).toContain('+edit 1');
    expect(reviewerArgs[1]).toContain('openspec/changes/demo/specs/x/spec.md');
  });

  it('Advisory never blocks', async () => {
    const root = await initRepo(FILES);
    const a = agents(() => verdict('changes_requested', [{ severity: 'high', message: 'bad' }]));
    const run = createRunner({ root, config: config({ reviewer: 'advisory' }), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { spawnClaude: a.claude.spawnClaude, exec: pass } });
    expect(await run.start()).toBe('completed');
    expect(run.getTaskStatus('1.1')).toBe('done');
    expect(run.events.some((e) => e.type === 'review_result' && e.verdict === 'changes_requested')).toBe(true);
  });

  it('Low findings and inconclusive do not block', async () => {
    for (const answer of [verdict('changes_requested', [{ severity: 'low', message: 'nit' }]), 'no json here']) {
      const root = await initRepo(FILES);
      const a = agents(() => answer);
      const run = createRunner({ root, config: config({ reviewer: 'blocking' }), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { spawnClaude: a.claude.spawnClaude, exec: pass } });
      expect(await run.start()).toBe('completed');
      expect(run.getTaskStatus('1.1')).toBe('done');
    }
  });

  it('blocking in single-pass marks the task failed and rolls it back', async () => {
    const root = await initRepo(FILES);
    const a = agents(() => verdict('changes_requested', [{ severity: 'medium', message: 'bug' }]));
    const run = createRunner({ root, config: config({ reviewer: 'blocking' }), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { spawnClaude: a.claude.spawnClaude, exec: pass } });
    expect(await run.start()).toBe('failed');
    expect(run.getTaskStatus('1.1')).toBe('failed');
  });

  it('Reviewer cost counts toward the budget', async () => {
    const root = await initRepo(FILES);
    const a = agents(() => verdict('changes_requested', [{ severity: 'high', message: 'x' }]), { implementer: 0.4, reviewer: 0.7 });
    const run = createRunner({ root, config: config({ reviewer: 'blocking', runBudgetUsd: 1 }), change: 'demo', taskIds: ['1.1'], mode: 'loop', deps: { spawnClaude: a.claude.spawnClaude, exec: pass } });
    expect(await run.start()).toBe('budget_exceeded');
    expect(a.counts().implementer).toBe(1);
    expect(run.events.at(-1)).toMatchObject({ type: 'run_finished', totalCostUsd: 1.1 });
  });
});

describe('Reviewer without branch isolation', () => {
  it('Skipped with a single warning', async () => {
    const root = await tempDir('ralph-noreview-');
    await writeTree(root, FILES);
    const a = agents(() => verdict('changes_requested', [{ severity: 'high', message: 'x' }]));
    const run = createRunner({ root, config: config({ reviewer: 'blocking' }), change: 'demo', taskIds: ['1.1', '1.2'], mode: 'single', deps: { spawnClaude: a.claude.spawnClaude, exec: pass } });
    expect(await run.start()).toBe('completed');
    expect(a.counts().reviewer).toBe(0);
    expect(run.events.filter((e) => e.type === 'log' && /reviewer/i.test(e.text))).toHaveLength(1);
  });
});
