import { describe, expect, it } from 'vitest';
import { deleteTask, insertTask, moveTask, parseTasks, TaskEditError, updateTask } from '../../src/core/tasks-file.js';

const CRLF = ['# Tasks', '', '## 1. Setup', '- [ ] 1.1 First', '  - **Test plan:** one', '- [x] 1.2 Second', '  - **Files:** src/a.ts', '  - **After:** 1.1', ''].join('\r\n');

describe('Task editing helpers', () => {
  it('Edit keeps everything else', () => {
    const out = updateTask(CRLF, '1.1', { title: 'New title' });
    expect(out).toBe(CRLF.replace('- [ ] 1.1 First', '- [ ] 1.1 New title'));
    expect(out.split('\r\n').length).toBe(CRLF.split('\r\n').length);
    expect(out).not.toMatch(/[^\r]\n/);
    const second = parseTasks(out).find((t) => t.id === '1.2')!;
    expect(second).toMatchObject({ files: ['src/a.ts'], after: ['1.1'], done: true });
  });

  it('edits the body, indenting lines that are not indented', () => {
    const out = updateTask(CRLF, '1.1', { body: '- **Files:** x.ts\n  - **After:** 1.2\n\n' });
    expect(out).toContain('- [ ] 1.1 First\r\n  - **Files:** x.ts\r\n  - **After:** 1.2\r\n- [x] 1.2 Second');
    expect(parseTasks(out)[0]).toMatchObject({ files: ['x.ts'], after: ['1.2'] });
    expect(updateTask(CRLF, '1.1', { body: '' })).toContain('- [ ] 1.1 First\r\n- [x] 1.2 Second');
  });

  it('Insert gets the next id', () => {
    const md = '## 2. Build\n- [ ] 2.1 A\n- [ ] 2.3 C\n  - body\n\n## 3. Docs\n\nSome text.\n';
    const a = insertTask(md, { title: 'New build task', section: '2' });
    expect(a.id).toBe('2.4');
    expect(a.markdown).toContain('- [ ] 2.3 C\n  - body\n- [ ] 2.4 New build task\n\n## 3. Docs');
    const b = insertTask(a.markdown, { title: 'Write docs', section: '3. Docs', body: '- **Files:** README.md' });
    expect(b.id).toBe('3.1');
    expect(b.markdown).toContain('## 3. Docs\n- [ ] 3.1 Write docs\n  - **Files:** README.md\n\nSome text.');
    const tasks = parseTasks(b.markdown);
    expect(tasks.map((t) => [t.id, t.done])).toEqual([
      ['2.1', false],
      ['2.3', false],
      ['2.4', false],
      ['3.1', false],
    ]);
    expect(insertTask('', { title: 'First ever' })).toEqual({ markdown: '- [ ] 1.1 First ever\n', id: '1.1' });
    // Without a section: after the last task.
    expect(insertTask(md, { title: 'x' }).id).toBe('2.4');
  });

  it('Move and delete', () => {
    const md = '## 1. S\n- [x] 1.1 Done\n  - body of 1.1\n- [ ] 1.2 Open\n';
    const moved = moveTask(md, '1.1', 'down');
    expect(moved).toBe('## 1. S\n- [ ] 1.2 Open\n- [x] 1.1 Done\n  - body of 1.1\n');
    expect(moveTask(moved, '1.1', 'up')).toBe(md);
    const deleted = deleteTask(moved, '1.2');
    expect(deleted).toBe('## 1. S\n- [x] 1.1 Done\n  - body of 1.1\n');
    expect(parseTasks(deleted).map((t) => t.id)).toEqual(['1.1']);
    // Last block of a file without a trailing line break.
    expect(deleteTask('- [ ] 1.1 A\n- [ ] 1.2 B', '1.2')).toBe('- [ ] 1.1 A');
  });

  it('refuses unknown ids, empty titles and moves past the section edge', () => {
    expect(() => updateTask(CRLF, '9.9', { title: 'x' })).toThrow(/9\.9/);
    expect(() => deleteTask(CRLF, '9.9')).toThrow(TaskEditError);
    expect(() => updateTask(CRLF, '1.1', { title: '   ' })).toThrow(/empty/);
    expect(() => insertTask(CRLF, { title: '' })).toThrow(/empty/);
    expect(() => moveTask(CRLF, '1.1', 'up')).toThrow(/first/);
    expect(() => moveTask('## 1\n- [ ] 1.1 A\n## 2\n- [ ] 2.1 B\n', '1.1', 'down')).toThrow(/last/);
    expect(() => insertTask(CRLF, { title: 'x', section: 'nope' })).toThrow(/section/);
  });
});
