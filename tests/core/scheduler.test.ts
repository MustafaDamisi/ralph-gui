import { describe, expect, it } from 'vitest';
import { dependencyProblems, failedDependency, nextEligible, overlaps } from '../../src/core/scheduler.js';
import type { Task } from '../../src/core/tasks-file.js';

const t = (id: string, extra: Partial<Task> = {}): Task => ({ id, title: id, done: false, line: 0, body: '', ...extra });

describe('overlaps', () => {
  it('equal paths, folder prefixes both ways, case and backslashes', () => {
    expect(overlaps('site/styles.css', 'site/styles.css')).toBe(true);
    expect(overlaps('site/', 'site/styles.css')).toBe(true);
    expect(overlaps('site/styles.css', 'site/')).toBe(true);
    expect(overlaps('Site\\Styles.css', 'site/styles.css')).toBe(true);
    expect(overlaps('./site/a.css', 'site/a.css')).toBe(true);
    expect(overlaps('site/', 'site')).toBe(true);
    expect(overlaps('site/a.css', 'site/b.css')).toBe(false);
    expect(overlaps('site/', 'sites/a.css')).toBe(false);
    expect(overlaps('docs/a.md', 'docs/a.md.bak')).toBe(false);
  });
});

describe('nextEligible', () => {
  it('Pure eligibility function: skips a task whose files overlap a running one', () => {
    const queue = [t('1.1', { files: ['x/'] }), t('1.2', { files: ['X/y.ts'] }), t('1.3')];
    const r = nextEligible(queue, [queue[0]!], new Map(), new Set(['1.1', '1.2', '1.3']));
    expect(r.task?.id).toBe('1.3');
    expect(r.waiting).toEqual([{ taskId: '1.2', reason: 'files: x/' }]);
  });

  it('waits for queued dependencies; ignores ones outside the run', () => {
    const queue = [t('1.1'), t('2.1', { after: ['1.1'] }), t('2.2', { after: ['0.9'] })];
    const queued = new Set(queue.map((x) => x.id));
    const first = nextEligible(queue, [queue[0]!], new Map(), queued);
    expect(first.task?.id).toBe('2.2');
    expect(first.waiting).toEqual([{ taskId: '2.1', reason: 'after: 1.1' }]);
    const later = nextEligible(queue, [], new Map([['1.1', 'done'], ['2.2', 'done']]), queued);
    expect(later.task?.id).toBe('2.1');
  });

  it('returns no task when everything is finished, running or held', () => {
    const queue = [t('1.1', { files: ['a'] }), t('1.2', { files: ['a'] })];
    const r = nextEligible(queue, [queue[0]!], new Map(), new Set(['1.1', '1.2']));
    expect(r.task).toBeUndefined();
  });

  it('failedDependency reports a queued dependency that did not succeed', () => {
    const task = t('2.1', { after: ['1.1', '1.2'] });
    const queued = new Set(['1.1', '1.2', '2.1']);
    expect(failedDependency(task, new Map([['1.1', 'done']]), queued)).toBeUndefined();
    expect(failedDependency(task, new Map([['1.1', 'done'], ['1.2', 'failed']]), queued)).toBe('1.2');
  });
});

describe('dependencyProblems', () => {
  it('unknown ids, unselected open dependencies, and cycles of 2 and 3', () => {
    const all = [
      t('1.1', { after: ['1.2'] }),
      t('1.2', { after: ['1.1'] }),
      t('2.1', { after: ['2.3'] }),
      t('2.2', { after: ['2.1'] }),
      t('2.3', { after: ['2.2'] }),
      t('3.1', { after: ['9.9', '4.1', '5.1'] }),
      t('4.1'),
      t('5.1', { done: true }),
    ];
    const queue = all.filter((x) => !['4.1', '5.1'].includes(x.id));
    const p = dependencyProblems(queue, all);
    expect(p.unknown).toEqual(['9.9']);
    expect(p.unselectedOpen).toEqual(['4.1']);
    expect(p.cycles.map((c) => [...c].sort())).toEqual([
      ['1.1', '1.2'],
      ['2.1', '2.2', '2.3'],
    ]);
  });

  it('no problems for a clean plan', () => {
    const all = [t('1.1'), t('2.1', { after: ['1.1'] })];
    expect(dependencyProblems(all, all)).toEqual({ unknown: [], unselectedOpen: [], cycles: [] });
  });
});
