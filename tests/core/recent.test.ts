import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { readRecent, recordRecent } from '../../src/core/recent.js';
import { tempDir } from './helpers.js';

beforeEach(async () => {
  process.env.RALPH_GUI_HOME = await tempDir('ralph-home-');
});

async function dirs(n: number): Promise<string[]> {
  const base = await tempDir('ralph-recent-');
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const d = path.join(base, `repo${i}`);
    await mkdir(d);
    out.push(d);
  }
  return out;
}

describe('Recent repositories', () => {
  it('Most recent first, no duplicates', async () => {
    const [a, b] = await dirs(2);
    await recordRecent(a!);
    await recordRecent(b!);
    await recordRecent(a!);
    expect((await readRecent()).map((e) => e.path)).toEqual([a, b]);
  });

  it('dedupes case-insensitively on win32', async () => {
    const [a] = await dirs(1);
    await recordRecent(a!);
    await recordRecent(process.platform === 'win32' ? a!.toUpperCase() : a!);
    expect(await readRecent()).toHaveLength(1);
  });

  it('Capped at 10', async () => {
    const all = await dirs(12);
    for (const d of all) await recordRecent(d);
    const list = await readRecent();
    expect(list).toHaveLength(10);
    expect(list[0]!.path).toBe(all[11]);
  });

  it('Missing folders and corrupt file', async () => {
    const [a, b] = await dirs(2);
    await recordRecent(a!);
    await recordRecent(b!);
    await rm(b!, { recursive: true });
    expect((await readRecent()).map((e) => e.path)).toEqual([a]);

    await writeFile(path.join(process.env.RALPH_GUI_HOME!, 'recent.json'), '{oops');
    expect(await readRecent()).toEqual([]);
    await expect(recordRecent(a!)).resolves.toHaveLength(1);
  });
});
