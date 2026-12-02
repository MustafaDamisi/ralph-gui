/**
 * Opening the workspace in the user's own terminal, editor or file manager. The repo path is only
 * ever the `cwd` of the spawned process, never part of a command line.
 */
import { spawn, spawnSync } from 'node:child_process';

export type LaunchTarget = 'terminal' | 'editor' | 'folder';
export const LAUNCH_TARGETS: readonly LaunchTarget[] = ['terminal', 'editor', 'folder'];
export const SAFE_EDITOR = /^[A-Za-z0-9._-]+$/;
export const DEFAULT_EDITOR = 'code';

export interface LaunchCommand {
  command: string;
  args: string[];
  shell: boolean;
}

export interface LaunchOptions {
  platform: NodeJS.Platform;
  editor?: string;
  hasWindowsTerminal?: boolean;
}

export function launchCommand(target: LaunchTarget, { platform, editor = DEFAULT_EDITOR, hasWindowsTerminal = false }: LaunchOptions): LaunchCommand {
  if (!SAFE_EDITOR.test(editor)) throw new Error(`Invalid editor command ${JSON.stringify(editor)}: use a plain command name such as "code"`);
  const win = platform === 'win32';
  switch (target) {
    case 'terminal':
      if (win) return hasWindowsTerminal ? { command: 'wt.exe', args: ['-d', '.'], shell: false } : { command: 'cmd.exe', args: ['/c', 'start', '""', 'cmd.exe'], shell: false };
      if (platform === 'darwin') return { command: 'open', args: ['-a', 'Terminal', '.'], shell: false };
      return { command: 'x-terminal-emulator', args: [], shell: false };
    case 'editor':
      // Editors are usually .cmd shims on Windows, which need cmd.exe; the editor name is validated above.
      if (win) return { command: 'cmd.exe', args: ['/c', editor, '.'], shell: false };
      return { command: editor, args: ['.'], shell: false };
    case 'folder':
      if (win) return { command: 'explorer.exe', args: ['.'], shell: false };
      if (platform === 'darwin') return { command: 'open', args: ['.'], shell: false };
      return { command: 'xdg-open', args: ['.'], shell: false };
  }
}

export type Launcher = (cmd: LaunchCommand, cwd: string) => Promise<void>;

let wtCache: boolean | undefined;

export function hasWindowsTerminal(): boolean {
  if (process.platform !== 'win32') return false;
  wtCache ??= spawnSync('where', ['wt.exe'], { stdio: 'ignore', windowsHide: true }).status === 0;
  return wtCache;
}

/** Starts the app detached; resolves once it spawned, rejects if it could not start. */
export const defaultLauncher: Launcher = (cmd, cwd) =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd.command, cmd.args, { cwd, detached: true, stdio: 'ignore', shell: cmd.shell, windowsHide: false });
    child.once('error', (err) => reject(new Error(`Could not start ${cmd.command}: ${err.message}`)));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
