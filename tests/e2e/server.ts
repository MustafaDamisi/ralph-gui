/**
 * End-to-end server: the real app (built UI + API) on a temp git repo, with a scripted fake Claude.
 * Never runs the real `claude`, never uses the network. Started by Playwright's webServer.
 *
 * Test-only control routes (only in this script, never in the app):
 *   POST /__e2e/repo   { files?, openspec? } → { root }   a fresh git repo (one commit)
 *   POST /__e2e/claude { mode: "ok" | "hang" }             how the next Claude calls behave
 *   POST /__e2e/commit { root, message }                   commits everything (like a user would)
 *   POST /__e2e/git    { root, args }                      git output for assertions (POST: GETs go to the UI)
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { startClaude, type ClaudeChild } from '../../src/core/claude.js';
import type { SpawnClaudeFn } from '../../src/core/runner.js';
import { createApp } from '../../src/server/app.js';
import { createFakeChild, type FakeChild } from '../fakes/fake-claude.js';

const PORT = Number(process.env.E2E_PORT ?? 4399);
const here = path.dirname(fileURLToPath(import.meta.url));
const staticDir = path.resolve(here, '..', '..', 'dist', 'web');

// Isolate git and Ralph's home from the developer's machine.
const scratch = mkdtempSync(path.join(os.tmpdir(), 'ralph-e2e-'));
const gitConfig = path.join(scratch, 'gitconfig');
writeFileSync(gitConfig, '');
process.env.GIT_CONFIG_GLOBAL = gitConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.RALPH_GUI_HOME = path.join(scratch, 'home');

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let repoCount = 0;
function newRepo(files: Record<string, string>): string {
  const dir = path.join(scratch, `repo-${++repoCount}`);
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'E2E');
  git(dir, 'config', 'user.email', 'e2e@example.com');
  for (const [rel, content] of Object.entries({ 'README.md': '# demo\n', '.gitignore': '.ralph/\n', ...files })) {
    const full = path.join(dir, ...rel.split('/'));
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  return dir;
}

let mode: 'ok' | 'hang' = 'ok';
const live = new Set<FakeChild>();

const PLAN_FILES: Record<string, string> = {
  'openspec/changes/add-greeting/proposal.md': '# Proposal: add-greeting\n\n## Why\nUsers want a greeting.\n',
  'openspec/changes/add-greeting/tasks.md': '## 1. Build\n- [ ] 1.1 Write the greeting\n- [ ] 1.2 Document the greeting\n',
  'openspec/changes/add-greeting/specs/core/spec.md': '# core\n\n## ADDED Requirements\n\n### Requirement: Greeting\nIt MUST greet.\n\n#### Scenario: Hello\n- **WHEN** asked\n- **THEN** it says hello\n',
};

/** Plays Claude: a plan call writes a change; an implement call writes one file per task. */
async function play(args: string[], cwd: string, child: FakeChild): Promise<void> {
  const prompt = args[args.indexOf('-p') + 1] ?? '';
  if (prompt.includes('# Plan: requirements')) {
    for (const [rel, content] of Object.entries(PLAN_FILES)) {
      const full = path.join(cwd, ...rel.split('/'));
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  } else {
    const task = /## Task (\d+(?:\.\d+)*)/.exec(prompt)?.[1] ?? 'x';
    mkdirSync(path.join(cwd, 'src'), { recursive: true });
    writeFileSync(path.join(cwd, 'src', `task-${task}.txt`), `done ${task}\n`);
  }
  child.stdout.write(`${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Working on it.' }] } })}\n`);
  if (mode === 'hang') return; // stays alive until "Pause now" / Stop kills it
  child.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', total_cost_usd: 0.12, is_error: false, result: 'done' })}\n`);
  child.exit(0);
}

const spawnClaude: SpawnClaudeFn = (args, { cwd, onEvent }) =>
  startClaude({
    args,
    cwd,
    onEvent,
    spawn: (a, o) => {
      const child = createFakeChild();
      live.add(child);
      child.on('close', () => live.delete(child));
      void play(a, o.cwd, child);
      return child;
    },
  });

const root = newRepo({});
const app = createApp({
  root,
  port: PORT,
  staticDir,
  recordRecent: false,
  claudeCheck: () => true,
  deps: { spawnClaude, kill: (child: ClaudeChild) => (child as FakeChild).exit(1) },
});

app.post('/__e2e/repo', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { files?: Record<string, string> };
  return c.json({ root: newRepo(body.files ?? {}) });
});
app.post('/__e2e/claude', async (c) => {
  const body = (await c.req.json()) as { mode: 'ok' | 'hang' };
  mode = body.mode;
  return c.json({ mode });
});
app.post('/__e2e/commit', async (c) => {
  const body = (await c.req.json()) as { root: string; message: string };
  try {
    git(body.root, 'add', '-A');
    git(body.root, 'commit', '-q', '-m', body.message);
    return c.json({ head: git(body.root, 'rev-parse', 'HEAD') });
  } catch (err) {
    return c.json({ error: (err as Error).message }, 500);
  }
});
// POST: the app's static catch-all answers every GET with index.html.
app.post('/__e2e/git', async (c) => {
  const body = (await c.req.json()) as { root?: string; args: string[] };
  return c.text(git(body.root ?? root, ...body.args));
});

serve({ fetch: app.fetch, hostname: '127.0.0.1', port: PORT }, () => {
  console.log(`E2E server on http://127.0.0.1:${PORT} (repo ${root})`);
});
