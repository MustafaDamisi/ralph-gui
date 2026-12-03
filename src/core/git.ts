/**
 * The only module that runs git. Always an argument array through `execFile` (no shell),
 * with an injectable runner for tests.
 */
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface GitResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export type GitRunner = (args: string[], options: { cwd: string }) => Promise<GitResult>;

export const defaultGitRunner: GitRunner = (args, { cwd }) =>
  new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, maxBuffer: 32 * 1024 * 1024, windowsHide: true, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      (err, stdout, stderr) => {
        const errCode: unknown = err ? (err as { code?: unknown }).code : 0;
        const code = typeof errCode === 'number' ? errCode : null; // a string code (ENOENT) means git never ran
        resolve({ exitCode: code, stdout: stdout ?? '', stderr: stderr ?? (err ? err.message : '') });
      },
    );
  });

export class GitError extends Error {
  override name = 'GitError';
  constructor(
    message: string,
    readonly args: string[],
    readonly stderr: string,
  ) {
    super(message);
  }
}

export class GitConflictError extends GitError {
  override name = 'GitConflictError';
}

/** Pathspec that keeps Ralph's own files (`.ralph/`) out of every add, diff and status. */
export const EXCLUDE_RALPH = ':(exclude).ralph';

export const FALLBACK_IDENTITY = ['-c', 'user.name=Ralph GUI', '-c', 'user.email=ralph-gui@localhost'];

export interface FileStat {
  path: string;
  additions: number;
  deletions: number;
}

export function taskCommitMessage(id: string, title: string): string {
  return `ralph: ${id} ${title}`.replace(/[\r\n]+/g, ' ').trim();
}

export function parseNumstat(text: string): FileStat[] {
  return text
    .split('\n')
    .map((l) => l.replace(/\r$/, ''))
    .filter((l) => l.trim() !== '')
    .map((line) => {
      const [add = '0', del = '0', ...rest] = line.split('\t');
      return { path: rest.join('\t'), additions: Number(add) || 0, deletions: Number(del) || 0 };
    });
}

export type Git = ReturnType<typeof createGit>;

export type DirtyStatus = 'M' | 'A' | 'D' | 'R' | '??';

export interface DirtyFile {
  path: string;
  status: DirtyStatus;
}

/** Parses `git status --porcelain -z` (rename entries carry the old path in the next field). */
export function parsePorcelainZ(out: string): DirtyFile[] {
  const fields = out.split('\0');
  const files: DirtyFile[] = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i]!;
    if (entry.length < 4) continue;
    const x = entry[0]!;
    const y = entry[1]!;
    const file = entry.slice(3);
    if (x === 'R' || x === 'C') i += 1; // skip the original path
    let status: DirtyStatus;
    if (x === '?' && y === '?') status = '??';
    else {
      const letter = x !== ' ' ? x : y;
      status = letter === 'A' || letter === 'D' ? letter : letter === 'R' || letter === 'C' ? 'R' : 'M';
    }
    files.push({ path: file, status });
  }
  return files;
}

export interface GitOptions {
  /** Extra paths (relative to cwd) to keep out of every add, diff and status, e.g. a linked node_modules. */
  exclude?: string[];
}

export function createGit(cwd: string, run: GitRunner = defaultGitRunner, gitOptions: GitOptions = {}) {
  const EXCL = [EXCLUDE_RALPH, ...(gitOptions.exclude ?? []).map((p) => `:(exclude)${p}`)];
  const exec = (args: string[]): Promise<GitResult> => run(args, { cwd });

  /**
   * Exclude pathspecs for `git add`. git refuses an explicit exclude of a path it already ignores
   * ("The following paths are ignored…"), e.g. `.ralph/` in .gitignore, so those are left out: ignored
   * paths are never added anyway. Checked once per helper.
   */
  let addExcl: Promise<string[]> | undefined;
  const addExcludes = (): Promise<string[]> =>
    (addExcl ??= (async () => {
      const paths = ['.ralph', ...(gitOptions.exclude ?? [])];
      const kept: string[] = [];
      for (const p of paths) {
        const ignored = (await run(['check-ignore', '-q', '--no-index', p], { cwd })).exitCode === 0;
        if (!ignored) kept.push(`:(exclude)${p}`);
      }
      return kept;
    })());

  const must = async (args: string[]): Promise<string> => {
    const res = await exec(args);
    if (res.exitCode !== 0) {
      const detail = (res.stderr || res.stdout).trim();
      throw new GitError(`git ${args.filter((a) => !a.startsWith('user.')).join(' ')} failed${detail ? `: ${detail}` : ''}`, args, res.stderr);
    }
    return res.stdout;
  };

  let identity: string[] | undefined;
  const identityArgs = async (): Promise<string[]> => {
    if (identity === undefined) {
      const res = await exec(['config', 'user.email']);
      identity = res.exitCode === 0 && res.stdout.trim() !== '' ? [] : FALLBACK_IDENTITY;
    }
    return identity;
  };

  const refExists = async (ref: string): Promise<boolean> => (await exec(['rev-parse', '-q', '--verify', ref])).exitCode === 0;

  return {
    /** Raw access for small one-off commands in core modules; still execFile, never a shell. */
    exec,
    must,

    /** `git init -b main`, falling back for old git versions without `-b`. */
    async init(): Promise<void> {
      if ((await exec(['init', '-q', '-b', 'main'])).exitCode === 0) return;
      await must(['init', '-q']);
      await must(['symbolic-ref', 'HEAD', 'refs/heads/main']);
    },

    /** Effective config value (local, global or system), or undefined. */
    async configGet(key: string): Promise<string | undefined> {
      const res = await exec(['config', '--get', key]);
      const value = res.stdout.trim();
      return res.exitCode === 0 && value !== '' ? value : undefined;
    },

    async configSetLocal(key: string, value: string): Promise<void> {
      await must(['config', '--local', key, value]);
    },

    /** Stages every change except `.ralph/` (and the helper's extra excludes). */
    async addAll(): Promise<void> {
      await must(['add', '-A', '--', '.', ...(await addExcludes())]);
    },

    /** Paths `git add -A` would stage (respecting .gitignore, excluding .ralph/); changes nothing. */
    async addDryRun(): Promise<string[]> {
      const out = await must(['-c', 'core.quotePath=false', 'add', '-A', '--dry-run', '--', '.', ...(await addExcludes())]);
      return out
        .split('\n')
        .map((l) => /^add '(.*)'\r?$/.exec(l)?.[1])
        .filter((p): p is string => p !== undefined);
    },

    async isRepo(): Promise<boolean> {
      const res = await exec(['rev-parse', '--is-inside-work-tree']);
      return res.exitCode === 0 && res.stdout.trim() === 'true';
    },

    hasCommits: (): Promise<boolean> => refExists('HEAD'),

    /** Branch name, or undefined when HEAD is detached. */
    async currentBranch(): Promise<string | undefined> {
      const res = await exec(['symbolic-ref', '-q', '--short', 'HEAD']);
      return res.exitCode === 0 ? res.stdout.trim() : undefined;
    },

    /** The upstream of the current branch (e.g. `origin/main`), or undefined. Local refs only. */
    async upstream(): Promise<string | undefined> {
      const res = await exec(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
      const name = res.stdout.trim();
      return res.exitCode === 0 && name !== '' ? name : undefined;
    },

    /** Commits on HEAD not on `upstream` (ahead) and the reverse (behind). Never fetches. */
    async aheadBehind(upstream: string): Promise<{ ahead: number; behind: number }> {
      const [behind = '0', ahead = '0'] = (await must(['rev-list', '--left-right', '--count', `${upstream}...HEAD`])).trim().split(/\s+/);
      return { ahead: Number(ahead) || 0, behind: Number(behind) || 0 };
    },

    /** Up to `n` commits from HEAD, newest first. */
    async lastCommits(n: number): Promise<Array<{ hash: string; subject: string; author: string; date: string }>> {
      if (!(await refExists('HEAD'))) return [];
      const out = await must(['log', `-${n}`, '--format=%H%x1f%s%x1f%an%x1f%aI']);
      return out
        .split('\n')
        .map((l) => l.replace(/\r$/, ''))
        .filter((l) => l !== '')
        .map((l) => {
          const [hash = '', subject = '', author = '', date = ''] = l.split('\x1f');
          return { hash, subject, author, date };
        });
    },

    /** Path of `cwd` relative to the repo's top folder, with a trailing slash ('' at the top). */
    async prefix(): Promise<string> {
      return (await must(['rev-parse', '--show-prefix'])).trim();
    },

    async headCommit(): Promise<string> {
      return (await must(['rev-parse', 'HEAD'])).trim();
    },

    /** Changed or untracked paths anywhere in the repo, except under `.ralph/`. */
    async dirtyPaths(): Promise<string[]> {
      const out = await must(['status', '--porcelain', '-z', '--untracked-files=all', '--', ':(top)', ...EXCL]);
      return out
        .split('\0')
        .filter((e) => e.length > 3)
        .map((e) => e.slice(3));
    },

    /** Changed or untracked files outside `.ralph/`, with a one-letter status (`??` for untracked). */
    async dirtyFiles(): Promise<DirtyFile[]> {
      const out = await must(['status', '--porcelain', '-z', '--untracked-files=all', '--', ':(top)', ...EXCL]);
      return parsePorcelainZ(out);
    },

    /** True when git has no user.email, so commits would use the Ralph GUI fallback identity. */
    async needsFallbackIdentity(): Promise<boolean> {
      return (await identityArgs()).length > 0;
    },

    /**
     * Stages exactly `files` and commits only them, with hooks running (never --no-verify).
     * A failing hook throws GitError with its output; nothing is committed then.
     */
    async commitSelected(message: string, files: string[]): Promise<string> {
      const text = message.replace(/\r\n/g, '\n').trim();
      const cut = text.indexOf('\n');
      const subject = (cut === -1 ? text : text.slice(0, cut)).trim();
      const body = cut === -1 ? '' : text.slice(cut + 1).trim();
      if (subject === '') throw new GitError('The commit message is empty', ['commit'], '');
      if (files.length === 0) throw new GitError('No files selected', ['commit'], '');
      const specs = files.map((f) => `:(literal)${f}`);
      await must(['add', '-A', '--', ...specs]);
      const args = [...(await identityArgs()), 'commit', '-q', '-m', subject, ...(body ? ['-m', body] : []), '--', ...specs];
      const res = await exec(args);
      if (res.exitCode !== 0) {
        const output = [res.stdout, res.stderr].map((s) => s.trim()).filter(Boolean).join('\n');
        throw new GitError(`git commit failed${output ? `:\n${output}` : ''}`, args, res.stderr);
      }
      return (await must(['rev-parse', 'HEAD'])).trim();
    },

    async createBranch(name: string): Promise<void> {
      await must(['checkout', '-q', '-b', name]);
    },

    async checkout(name: string): Promise<void> {
      await must(['checkout', '-q', name]);
    },

    async branchExists(name: string): Promise<boolean> {
      return refExists(`refs/heads/${name}`);
    },

    /** Commits every change except `.ralph/` (hooks skipped: validators are the gate); returns the hash. */
    async commitAll(subject: string, body?: string): Promise<string> {
      await must(['add', '-A', '--', '.', ...(await addExcludes())]);
      const message = body === undefined ? ['-m', subject] : ['-m', subject, '-m', body];
      await must([...(await identityArgs()), 'commit', '-q', '--no-verify', '--allow-empty', ...message]);
      return (await must(['rev-parse', 'HEAD'])).trim();
    },

    /** One task commit: `ralph: <id> <title>` plus Ralph-Session / Ralph-Task trailers. */
    async commitTask(id: string, title: string, sessionId: string): Promise<string> {
      return this.commitAll(taskCommitMessage(id, title), `Ralph-Session: ${sessionId}\nRalph-Task: ${id}`);
    },

    /** Puts the working tree back to `commit`, removing untracked files except ignored ones and `.ralph/`. */
    async resetHard(commit: string): Promise<void> {
      await must(['reset', '-q', '--hard', commit]);
      await must(['clean', '-fdq', '-e', '.ralph']);
    },

    /** Stages every change except `.ralph/` (no commit). */
    async stageAll(): Promise<void> {
      await must(['add', '-A', '--', '.', ...(await addExcludes())]);
    },

    /** Diff of the index against `base`, excluding `.ralph/`. */
    async stagedDiff(base: string): Promise<string> {
      return must(['diff', '--cached', '--no-color', '--no-ext-diff', base, '--', '.', ...EXCL]);
    },

    async numstat(commit: string): Promise<FileStat[]> {
      return parseNumstat(await must(['diff', '--numstat', '--no-color', `${commit}^`, commit, '--', '.', ...EXCL]));
    },

    async diff(commit: string): Promise<string> {
      return must(['diff', '--no-color', '--no-ext-diff', `${commit}^`, commit, '--', '.', ...EXCL]);
    },

    /**
     * Reverts a commit and returns the revert commit. If the only conflicting file is `resolver.path`
     * (relative to cwd), it is resolved by writing `resolver.fix(<HEAD version>)`. Any other conflict
     * aborts the revert (branch unchanged) and throws GitConflictError.
     */
    async revert(commit: string, resolver?: { path: string; fix: (ours: string) => string }): Promise<string> {
      const id = await identityArgs();
      const args = [...id, 'revert', '--no-edit', commit];
      const res = await exec(args);
      if (res.exitCode === 0) return (await must(['rev-parse', 'HEAD'])).trim();
      if (!(await refExists('REVERT_HEAD'))) {
        throw new GitError(`git revert failed: ${(res.stderr || res.stdout).trim()}`, args, res.stderr);
      }
      const conflicts = (await must(['diff', '--name-only', '--diff-filter=U', '--relative']))
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      if (resolver && conflicts.length === 1 && conflicts[0] === resolver.path) {
        try {
          const ours = await must(['show', `HEAD:./${resolver.path}`]);
          await writeFile(path.join(cwd, ...resolver.path.split('/')), resolver.fix(ours), 'utf8');
          await must(['add', '--', resolver.path]);
          await must([...id, '-c', 'core.editor=true', 'revert', '--continue']);
          return (await must(['rev-parse', 'HEAD'])).trim();
        } catch (err) {
          await exec(['revert', '--abort']);
          throw err;
        }
      }
      await exec(['revert', '--abort']);
      throw new GitConflictError(
        `Reverting ${commit.slice(0, 8)} conflicts with later changes in ${conflicts.join(', ') || 'the working tree'}`,
        args,
        res.stderr,
      );
    },

    /** `merge --no-ff`; on conflict aborts and throws GitConflictError. */
    async merge(branch: string, message: string): Promise<void> {
      const args = [...(await identityArgs()), 'merge', '--no-ff', '--no-edit', '-m', message, branch];
      const res = await exec(args);
      if (res.exitCode !== 0) {
        if (await refExists('MERGE_HEAD')) {
          await exec(['merge', '--abort']);
          throw new GitConflictError(`Merging ${branch} conflicts with the base branch`, args, res.stderr);
        }
        throw new GitError(`git merge failed: ${(res.stderr || res.stdout).trim()}`, args, res.stderr);
      }
    },

    /** Adds a detached worktree at `dir` for `commit`. */
    async worktreeAdd(dir: string, commit: string): Promise<void> {
      await must(['worktree', 'add', '-q', '--detach', dir, commit]);
    },

    async worktreeRemove(dir: string): Promise<void> {
      await exec(['worktree', 'remove', '--force', dir]);
    },

    async worktreePrune(): Promise<void> {
      await exec(['worktree', 'prune']);
    },

    /** Cherry-picks `commit`; on conflict aborts (tree unchanged) and throws GitConflictError. */
    async cherryPick(commit: string): Promise<void> {
      const args = [...(await identityArgs()), 'cherry-pick', '--allow-empty', '--keep-redundant-commits', commit];
      const res = await exec(args);
      if (res.exitCode === 0) return;
      if (await refExists('CHERRY_PICK_HEAD')) {
        await exec(['cherry-pick', '--abort']);
        throw new GitConflictError(`Cherry-picking ${commit.slice(0, 8)} conflicts with commits landed meanwhile`, args, res.stderr);
      }
      throw new GitError(`git cherry-pick failed: ${(res.stderr || res.stdout).trim()}`, args, res.stderr);
    },

    /**
     * Applies `commit` to the working tree without committing. Conflicting files keep their markers;
     * returns their paths (relative to cwd), or [] when everything applied cleanly. Never leaves a
     * cherry-pick in progress.
     */
    async cherryPickNoCommit(commit: string): Promise<string[]> {
      const res = await exec([...(await identityArgs()), 'cherry-pick', '--no-commit', commit]);
      const conflicted = (await must(['diff', '--name-only', '--diff-filter=U', '--relative']))
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      await exec(['cherry-pick', '--quit']);
      if (res.exitCode !== 0 && conflicted.length === 0) {
        throw new GitError(`git cherry-pick --no-commit failed: ${(res.stderr || res.stdout).trim()}`, ['cherry-pick', commit], res.stderr);
      }
      return conflicted;
    },

    /** The given files (relative to cwd) that still contain a line starting with a conflict marker. */
    async filesWithConflictMarkers(files: string[]): Promise<string[]> {
      const marker = /^(<{7}|={7}|>{7})(\s|$)/m;
      const out: string[] = [];
      for (const f of files) {
        try {
          if (marker.test(await readFile(path.join(cwd, ...f.split('/')), 'utf8'))) out.push(f);
        } catch {
          // deleted while resolving: no markers
        }
      }
      return out;
    },

    /** Adds every change (minus exclusions) to the last commit, keeping its message. Returns the new hash. */
    async amendAll(): Promise<string> {
      await must(['add', '-A', '--', '.', ...(await addExcludes())]);
      await must([...(await identityArgs()), 'commit', '-q', '--amend', '--no-edit', '--no-verify', '--allow-empty']);
      return (await must(['rev-parse', 'HEAD'])).trim();
    },

    /** Restores one file to its HEAD version. */
    async restoreFile(relPath: string): Promise<void> {
      await must(['checkout', 'HEAD', '--', relPath]);
    },

    async deleteBranch(name: string): Promise<void> {
      await must(['branch', '-q', '-D', name]);
    },
  };
}
