import { describe, expect, it } from 'vitest';
import { parseStreamLine, parseUsage } from '../../src/core/claude.js';
import { mergeConfig } from '../../src/core/config.js';
import { createRunner } from '../../src/core/runner.js';
import { fakeSpawnClaude, type Script } from '../fakes/fake-claude.js';
import { tempDir, writeTree } from './helpers.js';

const result = (extra: Record<string, unknown>) => ({ type: 'result', subtype: 'success', total_cost_usd: 0.05, is_error: false, result: 'done', ...extra });

async function attemptFinished(script: Script, model?: string) {
  const root = await tempDir('ralph-tokens-');
  await writeTree(root, { 'openspec/changes/demo/tasks.md': '- [ ] 1.1 A\n', 'openspec/changes/demo/proposal.md': '# P' });
  const claude = fakeSpawnClaude(script);
  const run = createRunner({
    root,
    config: mergeConfig({ validators: [], isolation: 'none', ...(model ? { model } : {}) }, []),
    change: 'demo',
    taskIds: ['1.1'],
    mode: 'single',
    deps: { spawnClaude: claude.spawnClaude, exec: async () => ({ exitCode: 0, output: '' }) },
  });
  await run.start();
  return run.events.find((e) => e.type === 'attempt_finished')!;
}

describe('Token capture', () => {
  it('parses usage numbers and ignores everything else', () => {
    expect(parseUsage({ input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 5, cache_creation_input_tokens: 1, service_tier: 'x' })).toEqual({
      inputTokens: 10,
      outputTokens: 2,
      cacheReadInputTokens: 5,
      cacheCreationInputTokens: 1,
    });
    expect(parseUsage({ input_tokens: 'many' })).toBeUndefined();
    expect(parseUsage(undefined)).toBeUndefined();
    const [ev] = parseStreamLine(JSON.stringify(result({ usage: { input_tokens: 7 }, unknown_field: { deep: true } })));
    expect(ev).toEqual({ type: 'result', costUsd: 0.05, isError: false, text: 'done', usage: { inputTokens: 7 } });
  });

  it('Tokens present', async () => {
    const ev = await attemptFinished({ lines: [result({ usage: { input_tokens: 1200, output_tokens: 300 } })] }, 'sonnet');
    expect(ev).toMatchObject({ type: 'attempt_finished', inputTokens: 1200, outputTokens: 300, model: 'sonnet' });
    expect(ev).not.toHaveProperty('cacheReadInputTokens');
    expect(ev).not.toHaveProperty('cacheCreationInputTokens');
  });

  it('Tokens absent', async () => {
    const ev = await attemptFinished({ lines: [result({})] });
    for (const key of ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens', 'model']) expect(ev).not.toHaveProperty(key);
  });
});
