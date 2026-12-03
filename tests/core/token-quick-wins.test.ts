import { describe, expect, it } from 'vitest';
import { mergeConfig, type RalphConfig } from '../../src/core/config.js';
import { buildConflictPrompt, buildImplementPrompt, buildPlanPrompt } from '../../src/core/prompts.js';
import { buildReviewerPrompt } from '../../src/core/reviewer.js';
import { createRunner } from '../../src/core/runner.js';
import { ValidateRun } from '../../src/core/runs.js';
import { runValidators, type ExecFn } from '../../src/core/validators.js';
import { assistantLine, fakeSpawnClaude, resultLine } from '../fakes/fake-claude.js';
import { tempDir, writeTree } from './helpers.js';

const VALIDATORS = [
  { id: 'typecheck', command: 'npm run typecheck' },
  { id: 'test', command: 'npm run test' },
  { id: 'lint', command: 'npm run lint' },
];

/** typecheck fails, everything else passes; records which validator commands ran. */
function recordingExec(): { exec: ExecFn; ran: string[] } {
  const ran: string[] = [];
  const exec: ExecFn = async (command) => {
    if (command.startsWith('git')) return { exitCode: 0, output: '' };
    ran.push(command);
    return command.includes('typecheck') ? { exitCode: 1, output: 'TS2322' } : { exitCode: 0, output: 'ok' };
  };
  return { exec, ran };
}

async function repo(): Promise<string> {
  const dir = await tempDir('ralph-tqw-');
  await writeTree(dir, {
    'openspec/changes/demo/tasks.md': '# Tasks\n\n## 1. A\n- [ ] 1.1 First task\n',
    'openspec/changes/demo/proposal.md': '# Proposal',
    'openspec/changes/demo/specs/core/spec.md': '# spec',
  });
  return dir;
}

function config(overrides: Record<string, unknown> = {}): RalphConfig {
  return mergeConfig({ validators: VALIDATORS, isolation: 'none', ...overrides }, []);
}

async function implementOnce(cfg: RalphConfig) {
  const root = await repo();
  const v = recordingExec();
  const claude = fakeSpawnClaude({ lines: [assistantLine('done'), resultLine(0.01)] });
  const run = createRunner({ root, config: cfg, change: 'demo', taskIds: ['1.1'], mode: 'single', deps: { spawnClaude: claude.spawnClaude, exec: v.exec } });
  await run.start();
  return { ran: v.ran, results: run.events.filter((e) => e.type === 'validator_result') };
}

describe('Fail-fast validators', () => {
  it('runValidators stops after the first failure only with failFast', async () => {
    const a = recordingExec();
    expect(await runValidators(VALIDATORS, { cwd: '.', exec: a.exec, failFast: true })).toHaveLength(1);
    expect(a.ran).toEqual(['npm run typecheck']);
    const b = recordingExec();
    expect(await runValidators(VALIDATORS, { cwd: '.', exec: b.exec })).toHaveLength(3);
  });

  it('Stops at the first failure', async () => {
    const { ran, results } = await implementOnce(config());
    expect(ran).toEqual(['npm run typecheck']);
    expect(results).toHaveLength(1);
  });

  it('Validate tab runs everything', async () => {
    const root = await repo();
    const v = recordingExec();
    const run = new ValidateRun({ root, config: config(), deps: { exec: v.exec } });
    expect(await run.start()).toBe('failed');
    expect(v.ran).toEqual(VALIDATORS.map((x) => x.command));
  });

  it('Opt out', async () => {
    const { ran } = await implementOnce(config({ failFastValidators: false }));
    expect(ran).toEqual(VALIDATORS.map((x) => x.command));
  });
});

describe('Prompts', () => {
  const task = { id: '1.1', title: 'Do it', body: '' };

  it('No self-validation', () => {
    const prompt = buildImplementPrompt({
      change: 'demo',
      task,
      specPaths: [],
      validators: [
        { id: 'test', command: 'npm run test' },
        { id: 'build', command: 'npm run build' },
      ],
    });
    expect(prompt).toContain('npm run test');
    expect(prompt).toContain('npm run build');
    expect(prompt).toContain(
      'Run ONLY the single most relevant test for the files you changed. Do NOT run the full test suite, typecheck, lint, or build — the runner runs those after you finish.',
    );
    expect(prompt).toContain('the runner runs these after you finish');
    expect(prompt).not.toContain('Run them yourself');
  });

  it('Every prompt is terse', () => {
    const line = 'Be terse. Do not explain your changes, do not write a summary, do not add preamble. Output code and test changes only, plus at most 3 lines if a decision needs explaining.';
    const prompts = [
      buildImplementPrompt({ change: 'demo', task, specPaths: [], validators: [] }),
      buildConflictPrompt({ change: 'demo', task, files: ['a.ts'], specPaths: [], validators: [] }),
      buildPlanPrompt({ idea: 'an idea' }),
      buildReviewerPrompt({ change: 'demo', task, specPaths: [], diff: 'x' }),
    ];
    for (const p of prompts) expect(p).toContain(line);
  });
});
