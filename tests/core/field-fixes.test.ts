/**
 * Regressions from a real session (C:\Users\Mustafa\Desktop\test, 2026-12-03):
 * - Commit with AI always failed: Claude wrote the message, then the CLI ended with an error because
 *   the $0.10 budget was exceeded (Opus cost $0.18–$0.30), and the message was thrown away.
 * - A "write failing tests first" task deadlocked: validators must pass, the reviewer demanded failing tests.
 * - Runs that committed plan files were missing from History (their log did not start with run_started).
 * - `node --test` was refused for Node repos.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { parseUsage } from '../../src/core/claude.js';
import { loadConfig, mergeConfig } from '../../src/core/config.js';
import { readHistory, summarize } from '../../src/core/history.js';
import { buildImplementPrompt, buildPlanPrompt } from '../../src/core/prompts.js';
import { buildReviewerPrompt } from '../../src/core/reviewer.js';
import { createRunner } from '../../src/core/runner.js';
import { COMMIT_MESSAGE_BUDGET_USD, CommitMessageRun } from '../../src/core/runs.js';
import type { RunEvent } from '../../src/core/events.js';
import { fakeSpawnClaude, resultLine } from '../fakes/fake-claude.js';
import { gitAvailable, initRepo, isolateGitConfig } from './git-helpers.js';
import { tempDir, writeTree } from './helpers.js';

const MESSAGE = 'docs(openspec): archive polish-landing-ui\n\n- Move the change to openspec/archive\n- Merge the spec delta';
const assistant = (text: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const budgetError = (cost: number) => ({ type: 'result', subtype: 'error_max_budget_usd', total_cost_usd: cost, is_error: true, usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });

describe('Commit with AI after a CLI error', () => {
  it('uses the message Claude already wrote when the budget runs out', async () => {
    const claude = fakeSpawnClaude({ lines: [assistant(MESSAGE), budgetError(0.62)], exitCode: 1 });
    const run = new CommitMessageRun({ root: await tempDir('ralph-cm-'), config: mergeConfig({}, []), diff: 'diff --git a/x b/x', deps: { spawnClaude: claude.spawnClaude } });
    expect(await run.start()).toBe('completed');
    expect(run.message).toBe(MESSAGE);
    expect(run.costUsd).toBe(0.62);
    expect(run.events.some((e) => e.type === 'log' && /budget \$0\.50 used up, cost \$0\.62.*using the message/.test(e.text))).toBe(true);
  });

  it('names the budget when no message was written', async () => {
    const claude = fakeSpawnClaude({ lines: [budgetError(0.55)], exitCode: 1 });
    const run = new CommitMessageRun({ root: await tempDir('ralph-cm-'), config: mergeConfig({}, []), diff: 'diff', deps: { spawnClaude: claude.spawnClaude } });
    expect(await run.start()).toBe('failed');
    const end = run.events.at(-1)!;
    expect(end.type === 'run_finished' ? end.error : '').toMatch(/budget of \$0\.50 was used up \(this call cost \$0\.55\)/);
  });

  it('has a budget that covers one call with any model', () => {
    expect(COMMIT_MESSAGE_BUDGET_USD).toBeGreaterThanOrEqual(0.5);
  });

  it('all-zero usage on an error is "not reported", not 0', () => {
    expect(parseUsage({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })).toBeUndefined();
    expect(parseUsage({ input_tokens: 0, output_tokens: 12 })).toEqual({ inputTokens: 0, outputTokens: 12 });
  });
});

describe('No "failing tests" deadlock', () => {
  it('the plan procedure forbids tasks that end with failing tests', () => {
    const prompt = buildPlanPrompt({ idea: 'Add a dark mode toggle' });
    expect(prompt).toContain('Every task must leave the validators');
    expect(prompt).toContain('Never plan a task whose finished state is failing tests');
  });

  it('the reviewer never asks for failing validators', () => {
    const prompt = buildReviewerPrompt({ change: 'c', task: { id: '1.1', title: 'Write theme toggle tests', body: 'The tests must fail until 2.1 lands.' }, specPaths: [], diff: 'x' });
    expect(prompt).toContain('never request a change that would make them fail');
  });

  it('the implement prompt keeps red-phase tests skipped, not failing', () => {
    const prompt = buildImplementPrompt({ change: 'c', task: { id: '1.1', title: 'x', body: '' }, specPaths: [], validators: [] });
    expect(prompt).toContain('mark those tests skipped or todo');
  });
});

describe('History keeps runs whose log does not start with run_started', () => {
  it('summarizes an older log with a system line before run_started', async () => {
    const events = [
      { type: 'log', text: 'Committed the uncommitted plan files of demo to ralph/x.', stream: 'system', runId: 'x', seq: 0, ts: '2026-12-03T10:00:00.000Z' },
      { type: 'run_started', kind: 'implement', mode: 'loop', change: 'demo', runId: 'x', seq: 1, ts: '2026-12-03T10:00:00.000Z' },
      { type: 'run_finished', status: 'completed', totalCostUsd: 0.3, runId: 'x', seq: 2, ts: '2026-12-03T10:01:00.000Z' },
    ] as RunEvent[];
    expect(summarize('x', events)).toMatchObject({ kind: 'implement', change: 'demo', status: 'completed', totalCostUsd: 0.3 });
    const root = await tempDir('ralph-hist-old-');
    await writeTree(root, { '.ralph/runs/x.jsonl': `${events.map((e) => JSON.stringify(e)).join('\n')}\n` });
    expect((await readHistory(root)).runs.map((r) => r.id)).toEqual(['x']);
  });
});

describe.skipIf(!gitAvailable)('run_started comes first', () => {
  beforeAll(isolateGitConfig);

  it('logs the plan-files commit after run_started', async () => {
    const root = await initRepo({ 'README.md': 'x' });
    await writeTree(root, { 'openspec/changes/demo/tasks.md': '- [ ] 1.1 A\n', 'openspec/changes/demo/proposal.md': '# P' }); // uncommitted plan
    const claude = fakeSpawnClaude({ lines: [resultLine(0.1)] });
    const run = createRunner({ root, config: mergeConfig({ validators: [] }, []), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { spawnClaude: claude.spawnClaude } });
    expect(await run.start()).toBe('completed');
    expect(run.events[0]!.type).toBe('run_started');
    expect(run.events[1]).toMatchObject({ type: 'log', text: expect.stringContaining('Committed the uncommitted plan files') });
    expect((await readHistory(root)).runs).toHaveLength(1);
  });
});

describe('node --test for Node repos', () => {
  it('is in the default allowed tools', async () => {
    const root = await tempDir('ralph-node-');
    await writeTree(root, { 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) });
    expect((await loadConfig(root)).allowedTools).toContain('Bash(node --test*)');
  });
});
