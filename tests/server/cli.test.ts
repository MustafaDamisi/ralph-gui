import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { browserCommand, parseCliArgs } from '../../src/cli.js';

describe('parseCliArgs', () => {
  const cwd = path.resolve('/work/here');

  it('parses repo path and port', () => {
    expect(parseCliArgs(['../x', '--port', '5000'], cwd)).toEqual({ root: path.resolve(cwd, '../x'), port: 5000, open: true });
  });

  it('defaults to cwd, port 4317 and opening the browser', () => {
    expect(parseCliArgs([], cwd)).toEqual({ root: cwd, port: 4317, open: true });
  });

  it('supports --no-open and --port=N', () => {
    expect(parseCliArgs(['--no-open', '--port=6000', 'repo'], cwd)).toEqual({ root: path.resolve(cwd, 'repo'), port: 6000, open: false });
  });

  it('rejects bad ports, unknown flags and extra args', () => {
    expect(() => parseCliArgs(['--port', 'abc'], cwd)).toThrow(/Invalid --port/);
    expect(() => parseCliArgs(['--port'], cwd)).toThrow(/Invalid --port/);
    expect(() => parseCliArgs(['--yolo'], cwd)).toThrow(/Unknown option/);
    expect(() => parseCliArgs(['a', 'b'], cwd)).toThrow(/Unexpected argument/);
  });
});

describe('browserCommand', () => {
  it('uses start on win32, open on darwin, xdg-open elsewhere', () => {
    expect(browserCommand('http://x', 'win32')).toEqual({ command: 'cmd', args: ['/c', 'start', '""', 'http://x'] });
    expect(browserCommand('http://x', 'darwin').command).toBe('open');
    expect(browserCommand('http://x', 'linux').command).toBe('xdg-open');
  });
});
