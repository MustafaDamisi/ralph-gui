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
