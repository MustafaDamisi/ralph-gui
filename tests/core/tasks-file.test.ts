import { describe, expect, it } from 'vitest';
import { parseTasks, restoreCheckboxes, setTaskDone } from '../../src/core/tasks-file.js';

const MIXED = ['# Tasks', '', '## 1. Setup', '- [x] 1.1 Scaffold', '  - **Test plan:** run npm test', '- [ ] 1.2 Add parser', ''].join('\n');

describe('parseTasks', () => {
  it('Mixed tasks', () => {
    const tasks = parseTasks(MIXED);
    expect(tasks).toHaveLength(2);
    expect(tasks[0]).toMatchObject({ id: '1.1', title: 'Scaffold', done: true, section: '1. Setup', line: 3 });
    expect(tasks[0]!.body).toContain('Test plan');
    expect(tasks[1]).toMatchObject({ id: '1.2', title: 'Add parser', done: false, body: '' });
  });

  it('Non-task checkboxes ignored', () => {
    expect(parseTasks('- [ ] no id here\n- [x] also none')).toEqual([]);
  });

  it('accepts uppercase X and multi-level ids', () => {
    expect(parseTasks('- [X] 2.3.1 Deep')[0]).toMatchObject({ id: '2.3.1', done: true, title: 'Deep' });
  });

  it('body stops at the next heading or unindented text', () => {
    const md = ['- [ ] 1.1 A', '  detail', '', '## 2. Next', '  not body', '- [ ] 2.1 B', 'plain paragraph', '  - [ ] 2.2 Nested'].join('\n');
    const tasks = parseTasks(md);
    expect(tasks.map((t) => t.id)).toEqual(['1.1', '2.1', '2.2']);
    expect(tasks[0]!.body).toBe('  detail');
    expect(tasks[1]!.body).toBe('');
    expect(tasks[1]!.section).toBe('2. Next');
  });

  it('parses CRLF files', () => {
    const tasks = parseTasks(MIXED.replace(/\n/g, '\r\n'));
    expect(tasks.map((t) => [t.id, t.done])).toEqual([
      ['1.1', true],
      ['1.2', false],
    ]);
    expect(tasks[0]!.body).not.toContain('\r');
  });
});

describe('Task hints', () => {
  it('Hints parsed', () => {
    const md = [
      '- [ ] 3.1 Style it',
      '  - **Implementation:** x',
      '  - **Files:** `site/styles.css`, ./tests/, site\\index.html',
      '  - **After:** 1.1, 2.3, nope',
    ].join('\n');
    const [task] = parseTasks(md);
    expect(task!.files).toEqual(['site/styles.css', 'tests/', 'site/index.html']);
    expect(task!.after).toEqual(['1.1', '2.3']);
  });

  it('No hints', () => {
    const [task] = parseTasks('- [ ] 1.1 A\n  - **Implementation:** x\n  - **Test plan:** y\n');
    expect(task).not.toHaveProperty('files');
    expect(task).not.toHaveProperty('after');
  });

  it('parses the hints in this repo\'s own plan', async () => {
    const { readFile } = await import('node:fs/promises');
    const md = await readFile('openspec/changes/improve-parallel-scheduling/tasks.md', 'utf8').catch(() => undefined);
    if (md === undefined) return; // after archiving, the change folder has moved
    const t33 = parseTasks(md).find((t) => t.id === '3.3');
    expect(t33?.after).toEqual(['2.1', '3.1']);
    expect(t33?.files).toContain('src/core/runner.ts');
  });
});

describe('setTaskDone', () => {
  it('Tick preserves everything else (CRLF fixture)', () => {
    const md = '## 1. S\r\n- [ ] 1.1 First\r\n  - note\r\n- [ ] 1.2 Second\r\n';
    const out = setTaskDone(md, '1.2', true);
    expect(out).toBe('## 1. S\r\n- [ ] 1.1 First\r\n  - note\r\n- [x] 1.2 Second\r\n');
    expect(out.length).toBe(md.length);
    const changed = [...md].map((ch, i) => (ch === out[i] ? null : i)).filter((i) => i !== null);
    expect(changed).toHaveLength(1);
  });

  it('Unknown id throws with the id', () => {
    expect(() => setTaskDone(MIXED, '9.9', true)).toThrow(/9\.9/);
  });

  it('round trip: tick then parse; untick', () => {
    const ticked = setTaskDone(MIXED, '1.2', true);
    expect(parseTasks(ticked).every((t) => t.done)).toBe(true);
    const unticked = setTaskDone(ticked, '1.1', false);
    expect(parseTasks(unticked).map((t) => t.done)).toEqual([false, true]);
    expect(setTaskDone(MIXED, '1.1', true)).toBe(MIXED);
  });

  it('handles indented task lines', () => {
    expect(setTaskDone('  - [ ] 1.1 Indented', '1.1', true)).toBe('  - [x] 1.1 Indented');
  });
});

describe('restoreCheckboxes', () => {
  it('Claude ticked a box: reset it but keep other edits', () => {
    const before = '- [ ] 1.1 A\n- [x] 1.2 B\n';
    const after = '- [x] 1.1 A\n  - note added by Claude\n- [x] 1.2 B\n';
    expect(restoreCheckboxes(before, after)).toBe('- [ ] 1.1 A\n  - note added by Claude\n- [x] 1.2 B\n');
  });

  it('restores an unticked box and forces new tasks open', () => {
    expect(restoreCheckboxes('- [x] 1.1 A\r\n', '- [ ] 1.1 A\r\n- [x] 1.2 New\r\n')).toBe('- [x] 1.1 A\r\n- [ ] 1.2 New\r\n');
  });

  it('returns after unchanged when nothing differs', () => {
    expect(restoreCheckboxes('- [ ] 1.1 A\n', '- [ ] 1.1 A\nextra\n')).toBe('- [ ] 1.1 A\nextra\n');
  });
});
