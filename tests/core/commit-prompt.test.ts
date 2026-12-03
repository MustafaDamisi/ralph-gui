import { describe, expect, it } from 'vitest';
import { mergeConfig } from '../../src/core/config.js';
import { parseCommitMessage } from '../../src/core/prompts.js';
import { buildCommitMessageArgs, CommitMessageRun, resolveCommitModel } from '../../src/core/runs.js';
import { fakeSpawnClaude } from '../fakes/fake-claude.js';
import { tempDir } from './helpers.js';

const answer = (text: string, cost = 0.003) => ({ type: 'result', subtype: 'success', total_cost_usd: cost, is_error: false, result: text });

describe('Commit message run', () => {
  it('One cheap call, no tools', () => {
    const args = buildCommitMessageArgs('diff --git a/x b/x\n+hello', undefined);
    const joined = args.join(' ');
    expect(joined).toContain('--permission-mode default');
    expect(joined).toContain('--max-budget-usd 0.5');
    expect(args).not.toContain('--allowedTools');
    expect(args).not.toContain('--model');
    const prompt = args[1]!;
    expect(prompt).toContain('+hello');
    expect(prompt).toContain('72');
    expect(prompt).toContain('Conventional Commits');
    expect(prompt).toContain('Reply with ONLY the commit message');
    expect(prompt).toContain('Do not mention AI, Claude or Ralph GUI');
  });

  it('Model: picker, then commitModel, then Claude Code default', () => {
    const config = mergeConfig({ commitModel: 'haiku' }, []);
    expect(resolveCommitModel(config, 'opus')).toEqual({ model: 'opus', source: 'picker' });
    expect(resolveCommitModel(config)).toEqual({ model: 'haiku', source: 'settings' });
    expect(resolveCommitModel(mergeConfig({}, []))).toEqual({ model: undefined, source: 'default' });
  });

  it('Fences stripped', async () => {
    const claude = fakeSpawnClaude({ lines: [answer('```\nfeat(ui): add x\n\n- one\n```')] });
    const run = new CommitMessageRun({ root: await tempDir('ralph-cm-'), config: mergeConfig({}, []), diff: 'some diff', deps: { spawnClaude: claude.spawnClaude } });
    expect(await run.start()).toBe('completed');
    expect(run.message).toBe('feat(ui): add x\n\n- one');
    expect(run.costUsd).toBe(0.003);
    expect(run.kind).toBe('commit-message');
    expect(run.events[0]).toMatchObject({ type: 'run_started', kind: 'commit-message' });
    expect(run.events.at(-1)).toMatchObject({ type: 'run_finished', status: 'completed' });
    expect(parseCommitMessage('```text\nchore: x\n```')).toBe('chore: x');
    expect(parseCommitMessage('  fix: y  ')).toBe('fix: y');
  });

  it('refuses an empty diff before any Claude call', async () => {
    const claude = fakeSpawnClaude({ lines: [answer('feat: x')] });
    const run = new CommitMessageRun({ root: await tempDir('ralph-cm-'), config: mergeConfig({}, []), diff: '  ', deps: { spawnClaude: claude.spawnClaude } });
    expect(await run.start()).toBe('failed');
    expect(claude.calls).toHaveLength(0);
    expect(run.message).toBeUndefined();
  });
});
