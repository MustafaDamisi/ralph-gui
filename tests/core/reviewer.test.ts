import { describe, expect, it } from 'vitest';
import { runClaude } from '../../src/core/claude.js';
import { loadConfig } from '../../src/core/config.js';
import { blocks, buildReviewerArgs, buildReviewerPrompt, parseVerdict } from '../../src/core/reviewer.js';
import { fakeSpawn } from '../fakes/fake-claude.js';
import { tempDir, writeTree } from './helpers.js';

const task = { id: '1.1', title: 'Add parser', body: '  - **Test plan:** parse things' };

describe('Result text captured', () => {
  it('Text returned', async () => {
    const { spawn } = fakeSpawn({ lines: [{ type: 'result', total_cost_usd: 0.1, is_error: false, result: 'final answer' }] });
    expect((await runClaude({ args: [], cwd: '.', spawn, onEvent: () => undefined })).text).toBe('final answer');
    const { spawn: none } = fakeSpawn({ lines: [] });
    expect((await runClaude({ args: [], cwd: '.', spawn: none, onEvent: () => undefined })).text).toBeUndefined();
  });
});

describe('Reviewer settings', () => {
  it('Defaults and validation', async () => {
    const dir = await tempDir();
    expect((await loadConfig(dir)).reviewer).toBe('off');
    await writeTree(dir, { '.ralph/config.json': '{"reviewer": "strict"}' });
    await expect(loadConfig(dir)).rejects.toThrow(/reviewer/);
    await writeTree(dir, { '.ralph/config.json': '{"reviewer": "blocking", "reviewerModel": "haiku"}' });
    expect(await loadConfig(dir)).toMatchObject({ reviewer: 'blocking', reviewerModel: 'haiku' });
    await writeTree(dir, { '.ralph/config.json': '{"reviewerModel": "a b"}' });
    await expect(loadConfig(dir)).rejects.toThrow(/reviewerModel/);
  });
});

describe('Reviewer invocation', () => {
  it('Read-only reviewer', () => {
    const args = buildReviewerArgs('P', { model: 'haiku', maxBudgetUsd: 1.5 });
    const tools = args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--model'));
    expect(tools).toEqual(['Read', 'Glob', 'Grep']);
    expect(args.join(' ')).toContain('--model haiku');
    expect(args.slice(-2)).toEqual(['--max-budget-usd', '1.5']);
    expect(args).toContain('acceptEdits');
  });

  it('Long diff truncated; prompt has task, specs and format', () => {
    const diff = `${'a'.repeat(60_000)}${'b'.repeat(40_000)}`;
    const prompt = buildReviewerPrompt({ change: 'demo', task, specPaths: ['openspec/changes/demo/specs/x/spec.md'], diff });
    expect(prompt).toContain('a'.repeat(60_000));
    expect(prompt).not.toContain('bbbbbbbbbb');
    expect(prompt).toContain('diff truncated');
    expect(prompt).toContain('1.1');
    expect(prompt).toContain('parse things');
    expect(prompt).toContain('openspec/changes/demo/specs/x/spec.md');
    expect(prompt).toContain('"verdict"');
    expect(buildReviewerPrompt({ change: 'd', task, specPaths: [], diff: 'small' })).not.toContain('diff truncated');
  });
});

describe('Verdict parsing', () => {
  it('Fenced verdict; unknown severities dropped', () => {
    const text = 'I looked at it.\n```json\n{"verdict":"changes_requested","summary":"s","findings":[{"severity":"high","file":"src/a.ts","line":3,"message":"missing scenario X"},{"severity":"bogus","message":"x"}]}\n```';
    expect(parseVerdict(text)).toEqual({ verdict: 'changes_requested', summary: 's', findings: [{ severity: 'high', file: 'src/a.ts', line: 3, message: 'missing scenario X' }] });
  });

  it('bare JSON and the last block wins', () => {
    expect(parseVerdict('ok {"verdict":"approve","summary":"fine","findings":[]} done').verdict).toBe('approve');
    const two = '```json\n{"verdict":"approve","findings":[]}\n```\nWait, actually:\n```json\n{"verdict":"changes_requested","findings":[{"severity":"medium","message":"m"}]}\n```';
    expect(parseVerdict(two).verdict).toBe('changes_requested');
  });

  it('Garbage → inconclusive', () => {
    expect(parseVerdict('I think it looks fine').verdict).toBe('inconclusive');
    expect(parseVerdict(undefined).verdict).toBe('inconclusive');
    expect(parseVerdict('```json\n{nope\n```').verdict).toBe('inconclusive');
    expect(parseVerdict('{"verdict":"maybe"}').verdict).toBe('inconclusive');
  });

  it('blocks() only for high/medium change requests', () => {
    const v = (verdict: 'approve' | 'changes_requested' | 'inconclusive', sev: Array<'high' | 'medium' | 'low'>) => ({ verdict, summary: '', findings: sev.map((severity) => ({ severity, message: 'm' })) });
    expect(blocks(v('changes_requested', ['high']))).toBe(true);
    expect(blocks(v('changes_requested', ['low', 'medium']))).toBe(true);
    expect(blocks(v('changes_requested', ['low']))).toBe(false);
    expect(blocks(v('changes_requested', []))).toBe(false);
    expect(blocks(v('approve', ['high']))).toBe(false);
    expect(blocks(v('inconclusive', []))).toBe(false);
  });
});
