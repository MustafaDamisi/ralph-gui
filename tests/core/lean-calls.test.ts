import { describe, expect, it } from 'vitest';
import { buildClaudeArgs } from '../../src/core/claude.js';
import { loadConfig, mergeConfig } from '../../src/core/config.js';
import { createRunner } from '../../src/core/runner.js';
import { buildCommitMessageArgs, buildPlanArgs, COMMIT_SYSTEM_PROMPT } from '../../src/core/runs.js';
import { fakeSpawnClaude, resultLine } from '../fakes/fake-claude.js';
import { tempDir, writeTree } from './helpers.js';

const after = (args: string[], flag: string): string | undefined => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);

describe('Lean Claude calls', () => {
  it('the commit message call loads no tools, no MCP servers and uses its own short system prompt', () => {
    const args = buildCommitMessageArgs('diff --git a/x b/x', undefined);
    expect(after(args, '--tools')).toBe('');
    expect(args).toContain('--strict-mcp-config');
    expect(after(args, '--system-prompt')).toBe(COMMIT_SYSTEM_PROMPT);
    expect(COMMIT_SYSTEM_PROMPT.length).toBeLessThan(200);
    expect(args).not.toContain('--allowedTools');
  });

  it('nothing changes for implement and plan calls by default', () => {
    expect(buildClaudeArgs('P', { allowedTools: ['Read'] }, 1)).toEqual(['-p', 'P', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', '--allowedTools', 'Read', '--max-budget-usd', '1']);
    const plan = buildPlanArgs('P', mergeConfig({}, []));
    expect(plan).not.toContain('--strict-mcp-config');
    expect(plan).not.toContain('--tools');
  });

  it('loadMcpServers: false skips MCP servers in plan and implement runs', async () => {
    expect(buildPlanArgs('P', mergeConfig({ loadMcpServers: false }, []))).toContain('--strict-mcp-config');
    const root = await tempDir('ralph-lean-');
    await writeTree(root, { 'openspec/changes/demo/tasks.md': '- [ ] 1.1 A\n', 'openspec/changes/demo/proposal.md': '# P' });
    const claude = fakeSpawnClaude({ lines: [resultLine(0.1)] });
    const run = createRunner({ root, config: mergeConfig({ validators: [], isolation: 'none', loadMcpServers: false }, []), change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { spawnClaude: claude.spawnClaude } });
    await run.start();
    expect(claude.calls[0]!.args).toContain('--strict-mcp-config');
    expect(claude.calls[0]!.args).not.toContain('--tools'); // built-in tools stay as they are
  });

  it('loadMcpServers defaults to true and is validated', async () => {
    expect((await loadConfig(await tempDir())).loadMcpServers).toBe(true);
    const dir = await tempDir();
    await writeTree(dir, { '.ralph/config.json': '{"loadMcpServers": "no"}' });
    await expect(loadConfig(dir)).rejects.toThrow(/loadMcpServers/);
  });
});
