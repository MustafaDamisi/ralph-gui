/**
 * Archiving a change: merging its spec deltas into `openspec/specs/` (computed in memory, all or
 * nothing) and recording open tasks that the user allowed to stay open.
 */
import { parseTasks } from './tasks-file.js';

export class ArchiveError extends Error {
  override name = 'ArchiveError';
}

type Section = 'ADDED' | 'MODIFIED' | 'REMOVED';

interface Block {
  name: string;
  text: string;
}

const REQ_HEADING = /^### Requirement:\s*(.+?)\s*$/;
const KEYWORDS = /(\*\*(?:GIVEN|WHEN|THEN|AND)\*\*)/;

/** Splits a delta into its ADDED / MODIFIED / REMOVED bodies. */
function deltaSections(delta: string): Partial<Record<Section, string>> {
  const out: Partial<Record<Section, string>> = {};
  const lines = delta.split(/\r?\n/);
  let current: Section | undefined;
  let buf: string[] = [];
  const flush = (): void => {
    if (current) out[current] = (out[current] ?? '') + buf.join('\n');
    buf = [];
  };
  for (const line of lines) {
    const m = /^## (ADDED|MODIFIED|REMOVED) Requirements\s*$/.exec(line);
    if (m) {
      flush();
      current = m[1] as Section;
      continue;
    }
    if (/^## /.test(line)) {
      flush();
      current = undefined;
      continue;
    }
    buf.push(line);
  }
  flush();
  return out;
}

/** Requirement blocks: from a `### Requirement:` heading to the next one (or the end). */
function blocks(body: string): Block[] {
  const lines = body.split(/\r?\n/);
  const out: Block[] = [];
  let cur: { name: string; lines: string[] } | undefined;
  for (const line of lines) {
    const m = REQ_HEADING.exec(line);
    if (m) {
      if (cur) out.push({ name: cur.name, text: cur.lines.join('\n').trimEnd() });
      cur = { name: m[1]!, lines: [line] };
    } else if (cur) {
      cur.lines.push(line);
    }
  }
  if (cur) out.push({ name: cur.name, text: cur.lines.join('\n').trimEnd() });
  return out;
}

/** Drops `**` change highlighting but keeps the bold scenario keywords. */
export function unbold(text: string): string {
  // Odd indexes are the captured keywords, which stay as they are.
  return text
    .split(KEYWORDS)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/\*\*/g, '')))
    .join('');
}

interface ParsedSpec {
  head: string;
  reqs: Block[];
}

function parseSpecFile(text: string): ParsedSpec {
  const lines = text.split(/\r?\n/);
  const first = lines.findIndex((l) => REQ_HEADING.test(l));
  if (first === -1) return { head: text.trimEnd(), reqs: [] };
  return { head: lines.slice(0, first).join('\n').trimEnd(), reqs: blocks(lines.slice(first).join('\n')) };
}

function render(spec: ParsedSpec): string {
  return `${[spec.head, ...spec.reqs.map((r) => r.text)].join('\n\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

export interface MergeResult {
  files: Map<string, string>;
  log: string[];
}

/**
 * Computes the new spec text for every domain touched by `deltas`. Throws ArchiveError (naming
 * the domain and requirement) before producing anything if any step cannot be applied.
 */
export function computeSpecMerge(
  current: Map<string, string | undefined>,
  deltas: Map<string, string>,
  { change, date }: { change: string; date: string },
): MergeResult {
  const files = new Map<string, string>();
  const log: string[] = [];
  for (const domain of [...deltas.keys()].sort()) {
    const sections = deltaSections(deltas.get(domain)!);
    const existing = current.get(domain);
    if (existing === undefined && (sections.MODIFIED?.trim() || sections.REMOVED?.trim())) {
      throw new ArchiveError(`${domain}: MODIFIED/REMOVED requirements target a spec that does not exist`);
    }
    const spec: ParsedSpec =
      existing === undefined
        ? {
            head: `# ${domain} Specification\n\n## Purpose\nRequirements introduced by change \`${change}\`.\n\n_Introduced by change \`${change}\` (archived ${date})._\n\n## Requirements`,
            reqs: [],
          }
        : parseSpecFile(existing);
    const index = (name: string): number => spec.reqs.findIndex((r) => r.name === name);

    for (const b of blocks(sections.MODIFIED ?? '')) {
      const i = index(b.name);
      if (i === -1) throw new ArchiveError(`${domain}: MODIFIED requirement not found: ${b.name}`);
      spec.reqs[i] = { name: b.name, text: unbold(b.text) };
      log.push(`${domain}: MODIFIED ${b.name}`);
    }
    for (const b of blocks(sections.REMOVED ?? '')) {
      const i = index(b.name);
      if (i === -1) throw new ArchiveError(`${domain}: REMOVED requirement not found: ${b.name}`);
      spec.reqs.splice(i, 1);
      log.push(`${domain}: REMOVED ${b.name}`);
    }
    for (const b of blocks(sections.ADDED ?? '')) {
      if (index(b.name) !== -1) throw new ArchiveError(`${domain}: ADDED requirement already exists: ${b.name}`);
      spec.reqs.push(b);
      log.push(`${domain}: ADDED ${b.name}`);
    }
    if (existing !== undefined && !spec.head.includes(`\`${change}\``)) {
      spec.head = spec.head.replace(/(_Introduced by change `[^`]+` \(archived [^)]+\)\._)/, `$1 _Updated by \`${change}\` (${date})._`);
    }
    files.set(domain, render(spec));
  }
  return { files, log };
}

/** Adds a "Status at archive" line under each allowed open task block, keeping line endings. */
export function annotateOpenTasks(tasksMd: string, taskIds: string[], date: string): string {
  if (taskIds.length === 0) return tasksMd;
  const eol = tasksMd.includes('\r\n') ? '\r\n' : '\n';
  const lines = tasksMd.split(/\r?\n/);
  const inserts = parseTasks(tasksMd)
    .filter((t) => taskIds.includes(t.id) && !t.done)
    .map((t) => ({ after: t.line + (t.body === '' ? 0 : t.body.split('\n').length), indent: /^(\s*)/.exec(lines[t.line]!)![1]! }))
    .sort((a, b) => b.after - a.after);
  for (const ins of inserts) {
    lines.splice(ins.after + 1, 0, `${ins.indent}  - **Status at archive (${date}):** not done (allowed at archive).`);
  }
  return lines.join(eol);
}
