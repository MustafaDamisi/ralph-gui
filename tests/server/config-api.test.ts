import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { tempDir, writeTree } from '../core/helpers.js';

const BASE = 'http://127.0.0.1:4317';

async function client(files: Record<string, string>) {
  const root = await tempDir('ralph-cfg-');
  await writeTree(root, files);
  const app = createApp({ root, recordRecent: false });
  const req = (p: string, init?: RequestInit) => app.request(`${BASE}${p}`, init);
  const put = (body: unknown) => req('/api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { root, req, put };
}

interface ConfigBody {
  detectedLanguage: { language: string; marker?: string; alsoDetected: string[] };
  detectedValidators: Array<{ id: string; command: string }>;
  effective: { projectLanguage: string; validators: Array<{ command: string }> } | null;
  defaults: { allowedTools: string[] };
}

describe('Language in the config API', () => {
  it('returns detectedLanguage next to detectedValidators, with per-language defaults', async () => {
    const { req } = await client({ 'go.mod': 'module x\n' });
    const body = (await (await req('/api/config')).json()) as ConfigBody;
    expect(body.detectedLanguage).toEqual({ language: 'go', marker: 'go.mod', alsoDetected: [] });
    expect(body.detectedValidators.map((v) => v.command)).toEqual(['go test ./...', 'go vet ./...', 'go build ./...']);
    expect(body.defaults.allowedTools).toContain('Bash(go test *)');
  });

  it('Override wins: saving language "python" switches validators, detection still reports node', async () => {
    const { root, req, put } = await client({ 'package.json': JSON.stringify({ scripts: { test: 'x' } }) });
    expect((await put({ language: 'python' })).status).toBe(200);
    expect(JSON.parse(readFileSync(path.join(root, '.ralph', 'config.json'), 'utf8'))).toEqual({ language: 'python' });
    const body = (await (await req('/api/config')).json()) as ConfigBody;
    expect(body.detectedLanguage.language).toBe('node');
    expect(body.effective?.projectLanguage).toBe('python');
    expect(body.detectedValidators).toEqual([{ id: 'test', command: 'python -m unittest' }]);
  });

  it('rejects an unknown language with 400', async () => {
    const { put } = await client({});
    const res = await put({ language: 'cobol' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('language');
  });

  it('the overview reports the effective language', async () => {
    const { req } = await client({ 'Cargo.toml': '[package]\n' });
    expect(((await (await req('/api/overview')).json()) as { language: string }).language).toBe('rust');
  });
});
