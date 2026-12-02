import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/core/config.js';
import { MAX_SESSIONS, REPLAY_BYTES, TerminalManager, TerminalUnavailableError, type TerminalEvent } from '../../src/core/terminal.js';
import { fakePtyFactory } from '../fakes/fake-pty.js';
import { tempDir, writeTree } from './helpers.js';

function manager(platform: NodeJS.Platform = 'win32') {
  const f = fakePtyFactory();
  const killed: number[] = [];
  const m = new TerminalManager({ loadPty: f.loadPty, killTree: (pid) => killed.push(pid), platform, env: { SHELL: '/bin/zsh' } });
  return { m, f, killed };
}

describe('Terminal sessions', () => {
  it('Create in the workspace root (win32 PowerShell, posix $SHELL)', async () => {
    const { m, f } = manager('win32');
    const s = await m.create('C:\\repo', 100, 30);
    expect(s.cwd).toBe('C:\\repo');
    expect(f.spawned[0]).toMatchObject({ shell: 'powershell.exe', args: ['-NoLogo'], cwd: 'C:\\repo', cols: 100, rows: 30 });
    const posix = manager('linux');
    await posix.m.create('/repo', 5000, 1);
    expect(posix.f.spawned[0]).toMatchObject({ shell: '/bin/zsh', args: [], cols: 500, rows: 5 });
  });

  it('Limit', async () => {
    const { m } = manager();
    for (let i = 0; i < MAX_SESSIONS; i++) await m.create('C:\\r', 80, 24);
    await expect(m.create('C:\\r', 80, 24)).rejects.toThrow(/4/);
  });

  it('Module missing', async () => {
    const m = new TerminalManager({
      loadPty: async () => {
        throw new Error('Cannot find module');
      },
    });
    await expect(m.create('C:\\r', 80, 24)).rejects.toBeInstanceOf(TerminalUnavailableError);
  });
});

describe('Session I/O', () => {
  it('Replay after reconnect, then live data; input and resize forwarded', async () => {
    const { m, f } = manager();
    const { id } = await m.create('C:\\r', 80, 24);
    const pty = f.spawned[0]!.pty;
    pty.emit('a');
    pty.emit('b');
    pty.emit('c');
    const got: TerminalEvent[] = [];
    m.subscribe(id, 1, (e) => got.push(e));
    pty.emit('d');
    expect(got.map((e) => (e.type === 'data' ? e.data : 'x'))).toEqual(['b', 'c', 'd']);
    m.write(id, 'ls\r');
    m.resize(id, 120, 9999);
    expect(pty.written).toEqual(['ls\r']);
    expect(pty.sizes).toEqual([[120, 200]]);
  });

  it('Replay is capped at 256 KB and keeps the newest bytes', async () => {
    const { m, f } = manager();
    const { id } = await m.create('C:\\r', 80, 24);
    const pty = f.spawned[0]!.pty;
    for (let i = 0; i < 300; i++) pty.emit(`${String(i).padStart(4, '0')}${'x'.repeat(1020)}`);
    pty.emit('THE-END');
    let total = 0;
    let last = '';
    m.subscribe(id, 0, (e) => {
      if (e.type === 'data') {
        total += Buffer.byteLength(e.data);
        last = e.data;
      }
    });
    expect(total).toBeLessThanOrEqual(REPLAY_BYTES);
    expect(total).toBeGreaterThan(REPLAY_BYTES - 1100);
    expect(last).toBe('THE-END');
  });

  it('one huge chunk keeps only its tail', async () => {
    const { m, f } = manager();
    const { id } = await m.create('C:\\r', 80, 24);
    f.spawned[0]!.pty.emit(`${'a'.repeat(REPLAY_BYTES)}TAIL`);
    let data = '';
    m.subscribe(id, 0, (e) => {
      if (e.type === 'data') data += e.data;
    });
    expect(Buffer.byteLength(data)).toBe(REPLAY_BYTES);
    expect(data.endsWith('TAIL')).toBe(true);
  });

  it('Close kills the tree and ends subscribers', async () => {
    const f = fakePtyFactory();
    const killed: number[] = [];
    const m = new TerminalManager({ loadPty: f.loadPty, killTree: (pid) => killed.push(pid), platform: 'win32' });
    const { id } = await m.create('C:\\r', 80, 24);
    const pid = f.spawned[0]!.pty.pid;
    const got: TerminalEvent[] = [];
    m.subscribe(id, 0, (e) => got.push(e));
    m.close(id);
    expect(killed).toEqual([pid]);
    expect(m.list()).toEqual([]);
    expect(got.at(-1)).toEqual({ type: 'exit', code: null });
    expect(() => m.write(id, 'x')).toThrow(/not found/);
  });

  it('shell exit removes the session; closeAll closes everything', async () => {
    const { m, f, killed } = manager();
    const a = await m.create('C:\\r', 80, 24);
    await m.create('C:\\r', 80, 24);
    const got: TerminalEvent[] = [];
    m.subscribe(a.id, 0, (e) => got.push(e));
    f.spawned[0]!.pty.exit(3);
    expect(got).toEqual([{ type: 'exit', code: 3 }]);
    expect(m.list()).toHaveLength(1);
    m.closeAll();
    expect(m.list()).toEqual([]);
    expect(killed).toHaveLength(1);
  });
});

describe('Terminal setting', () => {
  it('defaults to true; must be boolean', async () => {
    const dir = await tempDir();
    expect((await loadConfig(dir)).terminal).toBe(true);
    await writeTree(dir, { '.ralph/config.json': '{"terminal": false}' });
    expect((await loadConfig(dir)).terminal).toBe(false);
    await writeTree(dir, { '.ralph/config.json': '{"terminal": "no"}' });
    await expect(loadConfig(dir)).rejects.toThrow(/terminal/);
  });
});

describe('Regression: pid assigned after creation (Windows ConPTY)', () => {
  it('close kills the pid the PTY reports at close time, not the one at creation', async () => {
    const f = fakePtyFactory();
    const killed: number[] = [];
    const m = new TerminalManager({ loadPty: f.loadPty, killTree: (pid) => killed.push(pid), platform: 'win32' });
    const { id } = await m.create('C:\r', 80, 24);
    const pty = f.spawned[0]!.pty;
    pty.pid = 0; // what node-pty reports right after spawn on Windows
    expect(m.list()[0]!.pid).toBe(0);
    pty.pid = 7777; // ...and once the shell has started
    expect(m.list()[0]!.pid).toBe(7777);
    m.close(id);
    expect(killed).toEqual([7777]);
  });
});
