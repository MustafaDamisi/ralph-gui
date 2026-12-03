export interface Task {
  id: string;
  title: string;
  done: boolean;
  /** 0-based line index in the file. */
  line: number;
  /** Indented lines under the task, up to the next task or heading (joined with `\n`). */
  body: string;
  /** Text of the closest `##`-or-deeper heading above the task, if any. */
  section?: string;
  /** Scheduling hint from a `- **Files:** …` body line: paths, or folders ending in `/`. */
  files?: string[];
  /** Scheduling hint from a `- **After:** …` body line: ids of tasks this one depends on. */
  after?: string[];
}

const FILES_LINE = /^\s*-\s*\*\*Files:\*\*\s*(.+)$/;
const AFTER_LINE = /^\s*-\s*\*\*After:\*\*\s*(.+)$/;
const TASK_ID = /^\d+(?:\.\d+)*$/;

function splitList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim().replace(/^`+|`+$/g, '').trim())
    .filter((s) => s !== '');
}

/** Normalizes a hinted path: forward slashes, no leading `./`. */
export function normalizeHintPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^(\.\/)+/, '');
}

/** Reads `Files:` / `After:` hints from a task body. */
export function parseHints(body: string): Pick<Task, 'files' | 'after'> {
  const hints: Pick<Task, 'files' | 'after'> = {};
  for (const line of body.split('\n')) {
    const files = FILES_LINE.exec(line);
    if (files) {
      const list = splitList(files[1]!).map(normalizeHintPath).filter((p) => p !== '');
      if (list.length > 0) hints.files = list;
    }
    const after = AFTER_LINE.exec(line);
    if (after) {
      const list = splitList(after[1]!).filter((id) => TASK_ID.test(id));
      if (list.length > 0) hints.after = list;
    }
  }
  return hints;
}

export const TASK_RE = /^(\s*)- \[( |x|X)\] (\d+(?:\.\d+)*)\s+(.*)$/;
const HEADING_RE = /^#{1,6}\s+(.*?)\s*#*\s*$/;
const SECTION_RE = /^#{2,6}\s+(.*?)\s*#*\s*$/;

interface SplitFile {
  lines: string[];
  /** Offset of the first character of each line in the original string. */
  offsets: number[];
}

/** Splits on `\r?\n`, remembering where each line starts so edits can keep every other byte. */
function splitLines(markdown: string): SplitFile {
  const lines: string[] = [];
  const offsets: number[] = [];
  const re = /\r?\n/g;
  let start = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(markdown)) !== null) {
    lines.push(markdown.slice(start, m.index));
    offsets.push(start);
    start = m.index + m[0].length;
  }
  lines.push(markdown.slice(start));
  offsets.push(start);
  return { lines, offsets };
}

function indentWidth(s: string): number {
  let w = 0;
  for (const ch of s) {
    if (ch === ' ') w += 1;
    else if (ch === '\t') w += 4;
    else break;
  }
  return w;
}

export function parseTasks(markdown: string): Task[] {
  const { lines } = splitLines(markdown);
  const tasks: Task[] = [];
  let section: string | undefined;
  let current: { task: Task; indent: number; body: string[] } | undefined;

  const flush = (): void => {
    if (!current) return;
    while (current.body.length > 0 && current.body[current.body.length - 1]!.trim() === '') current.body.pop();
    current.task.body = current.body.join('\n');
    Object.assign(current.task, parseHints(current.task.body));
    current = undefined;
  };

  lines.forEach((text, index) => {
    const taskMatch = TASK_RE.exec(text);
    if (taskMatch) {
      flush();
      const [, indent = '', mark = ' ', id = '', title = ''] = taskMatch;
      const task: Task = { id, title: title.trim(), done: mark !== ' ', line: index, body: '' };
      if (section !== undefined) task.section = section;
      tasks.push(task);
      current = { task, indent: indentWidth(indent), body: [] };
      return;
    }
    if (HEADING_RE.test(text)) {
      flush();
      const sectionMatch = SECTION_RE.exec(text);
      if (sectionMatch) section = sectionMatch[1];
      return;
    }
    if (!current) return;
    if (text.trim() === '') {
      current.body.push(text);
    } else if (indentWidth(text) > current.indent) {
      current.body.push(text);
    } else {
      flush();
    }
  });
  flush();
  return tasks;
}

/** Index of the checkbox character (`' '`, `x` or `X`) in a task line. */
function checkboxColumn(lineText: string): number {
  const m = TASK_RE.exec(lineText);
  if (!m) throw new Error(`Not a task line: ${lineText}`);
  return (m[1] ?? '').length + 3; // "- [" is three characters
}

function withCheckbox(markdown: string, file: SplitFile, lineIndex: number, done: boolean): string {
  const lineText = file.lines[lineIndex]!;
  const col = checkboxColumn(lineText);
  const current = lineText[col];
  const isDone = current !== ' ';
  if (isDone === done) return markdown;
  const pos = file.offsets[lineIndex]! + col;
  return markdown.slice(0, pos) + (done ? 'x' : ' ') + markdown.slice(pos + 1);
}

/** Sets one task's checkbox and returns the new markdown; every other byte is unchanged. */
export function setTaskDone(markdown: string, id: string, done: boolean): string {
  const task = parseTasks(markdown).find((t) => t.id === id);
  if (!task) throw new Error(`Unknown task id: ${id}`);
  return withCheckbox(markdown, splitLines(markdown), task.line, done);
}

/**
 * Returns `after` with every task's checkbox reset to its state in `before` (matched by id).
 * Tasks that did not exist in `before` are reset to open: only the runner decides what is done.
 * All other edits in `after` are kept. Single-character swaps never shift offsets, so one split suffices.
 */
export function restoreCheckboxes(before: string, after: string): string {
  const original = new Map<string, boolean>();
  for (const t of parseTasks(before)) {
    if (!original.has(t.id)) original.set(t.id, t.done);
  }
  const file = splitLines(after);
  let result = after;
  for (const t of parseTasks(after)) {
    const wanted = original.get(t.id) ?? false;
    if (t.done !== wanted) result = withCheckbox(result, file, t.line, wanted);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Editing helpers: each changes only the affected task block(s) and keeps every other byte.
// A block is the task line plus its indented body lines (as parseTasks reads them).
// ---------------------------------------------------------------------------

export class TaskEditError extends Error {
  override name = 'TaskEditError';
}

interface Block {
  task: Task;
  /** First and last line index of the block (inclusive). */
  first: number;
  last: number;
  /** Byte range of the block's text, without the line break after its last line. */
  start: number;
  end: number;
}

function eolOf(markdown: string): string {
  return markdown.includes('\r\n') ? '\r\n' : '\n';
}

function blocksOf(markdown: string, file: SplitFile = splitLines(markdown)): Block[] {
  return parseTasks(markdown).map((task) => {
    const bodyLines = task.body === '' ? 0 : task.body.split('\n').length;
    const last = task.line + bodyLines;
    return { task, first: task.line, last, start: file.offsets[task.line]!, end: file.offsets[last]! + file.lines[last]!.length };
  });
}

function blockOf(markdown: string, id: string): { block: Block; blocks: Block[]; file: SplitFile } {
  const file = splitLines(markdown);
  const blocks = blocksOf(markdown, file);
  const block = blocks.find((b) => b.task.id === id);
  if (!block) throw new TaskEditError(`Unknown task id: ${id}`);
  return { block, blocks, file };
}

function cleanTitle(title: string): string {
  const t = title.replace(/\s+/g, ' ').trim();
  if (t === '') throw new TaskEditError('The task title must not be empty');
  return t;
}

/** Body lines indented under a task with `taskIndent`; trailing blank lines dropped. */
function bodyLines(body: string, taskIndent: string): string[] {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') lines.pop();
  while (lines.length > 0 && lines[0]!.trim() === '') lines.shift();
  const min = indentWidth(taskIndent);
  return lines.map((l) => (l.trim() === '' || indentWidth(l) > min ? l : `${taskIndent}  ${l.trimStart()}`));
}

function taskLine(indent: string, done: boolean, id: string, title: string): string {
  return `${indent}- [${done ? 'x' : ' '}] ${id} ${title}`;
}

function indentOfLine(line: string): string {
  return /^(\s*)/.exec(line)![1]!;
}

/** Changes a task's title and/or body; its id, checkbox and position stay. */
export function updateTask(markdown: string, id: string, change: { title?: string; body?: string }): string {
  const { block, file } = blockOf(markdown, id);
  const indent = indentOfLine(file.lines[block.first]!);
  const title = change.title === undefined ? block.task.title : cleanTitle(change.title);
  const head = change.title === undefined ? file.lines[block.first]! : taskLine(indent, block.task.done, id, title);
  const body = change.body === undefined ? file.lines.slice(block.first + 1, block.last + 1) : bodyLines(change.body, indent);
  const text = [head, ...body].join(eolOf(markdown));
  return markdown.slice(0, block.start) + text + markdown.slice(block.end);
}

interface Section {
  title: string;
  /** Leading number of "## 2. Build", if any. */
  number?: string;
  line: number;
}

function sectionsOf(file: SplitFile): Section[] {
  const out: Section[] = [];
  file.lines.forEach((text, line) => {
    const m = SECTION_RE.exec(text);
    if (!m) return;
    const title = m[1]!;
    const num = /^(\d+)[.)]?(\s|$)/.exec(title)?.[1];
    out.push({ title, line, ...(num ? { number: num } : {}) });
  });
  return out;
}

/** The id after `last` in its section: 2.3 → 2.4. */
function nextId(last: string): string {
  const parts = last.split('.');
  parts[parts.length - 1] = String(Number(parts[parts.length - 1]) + 1);
  return parts.join('.');
}

/**
 * Appends an open task after the last task of `section` (a heading's text, or its leading number),
 * else of the last section with tasks. Returns the new markdown and the new task's id.
 */
export function insertTask(markdown: string, input: { title: string; body?: string; section?: string }): { markdown: string; id: string } {
  const title = cleanTitle(input.title);
  const file = splitLines(markdown);
  const blocks = blocksOf(markdown, file);
  const sections = sectionsOf(file);
  const eol = eolOf(markdown);
  const ids = new Set(blocks.map((b) => b.task.id));

  let target: Section | undefined;
  if (input.section !== undefined && input.section.trim() !== '') {
    const want = input.section.trim();
    target = sections.find((s) => s.title === want || s.number === want);
    if (!target) throw new TaskEditError(`Unknown section: ${want}`);
  } else {
    const lastTask = blocks.at(-1);
    target = lastTask ? [...sections].reverse().find((s) => s.line < lastTask.first) : sections.at(-1);
  }
  const nextSection = target ? sections.find((s) => s.line > target!.line) : undefined;
  const inSection = blocks.filter((b) => (!target || b.first > target.line) && (!nextSection || b.first < nextSection.line));
  const last = inSection.at(-1);

  let id: string;
  if (last) id = nextId(last.task.id);
  else if (target) id = `${target.number ?? String(sections.indexOf(target) + 1)}.1`;
  else id = '1.1';
  while (ids.has(id)) id = nextId(id);

  const indent = last ? indentOfLine(file.lines[last.first]!) : '';
  const text = [taskLine(indent, false, id, title), ...bodyLines(input.body ?? '', indent)].join(eol);
  if (last) return { markdown: markdown.slice(0, last.end) + eol + text + markdown.slice(last.end), id };
  if (target) {
    const at = file.offsets[target.line]! + file.lines[target.line]!.length;
    return { markdown: markdown.slice(0, at) + eol + text + markdown.slice(at), id };
  }
  const sep = markdown === '' || markdown.endsWith('\n') ? '' : eol;
  return { markdown: `${markdown}${sep}${text}${eol}`, id };
}

/** Removes a task block (and the line break after it). */
export function deleteTask(markdown: string, id: string): string {
  const { block, file } = blockOf(markdown, id);
  const next = block.last + 1 < file.lines.length ? file.offsets[block.last + 1]! : markdown.length;
  if (next > block.end || block.start === 0) return markdown.slice(0, block.start) + markdown.slice(next);
  // The block is the end of a file without a trailing line break: drop the break before it instead.
  const prevEnd = block.start - (markdown.slice(0, block.start).endsWith('\r\n') ? 2 : 1);
  return markdown.slice(0, prevEnd) + markdown.slice(block.end);
}

/** Swaps a task with its neighbour in the same section, keeping both blocks (checkbox and body). */
export function moveTask(markdown: string, id: string, direction: 'up' | 'down'): string {
  const { block, blocks } = blockOf(markdown, id);
  const i = blocks.indexOf(block);
  const other = blocks[direction === 'up' ? i - 1 : i + 1];
  if (!other || other.task.section !== block.task.section) {
    throw new TaskEditError(`Task ${id} is already the ${direction === 'up' ? 'first' : 'last'} task of its section`);
  }
  const [a, b] = direction === 'up' ? [other, block] : [block, other];
  return markdown.slice(0, a.start) + markdown.slice(b.start, b.end) + markdown.slice(a.end, b.start) + markdown.slice(a.start, a.end) + markdown.slice(b.end);
}
