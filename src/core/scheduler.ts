/**
 * Pure scheduling rules for parallel runs: which task may start next, given the files tasks touch
 * (`Files:` hints) and the tasks they depend on (`After:` hints).
 */
import { normalizeHintPath, type Task } from './tasks-file.js';

function norm(p: string): string {
  return normalizeHintPath(p).toLowerCase();
}

/** Equal paths, or one is a folder (ending in `/`) containing the other. Case-insensitive. */
export function overlaps(a: string, b: string): boolean {
  const x = norm(a);
  const y = norm(b);
  if (x === y) return true;
  if (x.endsWith('/') && (y.startsWith(x) || y === x.slice(0, -1))) return true;
  if (y.endsWith('/') && (x.startsWith(y) || x === y.slice(0, -1))) return true;
  return false;
}

/** The first path in `a` that overlaps any path in `b`, if any. */
export function firstOverlap(a: string[] | undefined, b: string[] | undefined): string | undefined {
  if (!a || !b) return undefined;
  for (const x of a) for (const y of b) if (overlaps(x, y)) return x;
  return undefined;
}

export interface Waiting {
  taskId: string;
  reason: string;
}

/**
 * The first task in file order that is not finished or running, whose selected dependencies are
 * all `done`, and whose files do not overlap a running task. `queued` are the ids of the tasks
 * scheduled in this run; dependencies outside it count as satisfied.
 */
export function nextEligible(
  queue: Task[],
  running: Task[],
  finished: ReadonlyMap<string, string>,
  queued: ReadonlySet<string>,
): { task?: Task; waiting: Waiting[] } {
  const runningIds = new Set(running.map((t) => t.id));
  const waiting: Waiting[] = [];
  for (const task of queue) {
    if (finished.has(task.id) || runningIds.has(task.id)) continue;
    const pending = (task.after ?? []).find((id) => id !== task.id && queued.has(id) && finished.get(id) !== 'done');
    if (pending !== undefined) {
      waiting.push({ taskId: task.id, reason: `after: ${pending}` });
      continue;
    }
    let clash: string | undefined;
    // Report the busy path of the running task: that is what the user needs to see.
    for (const r of running) {
      clash = firstOverlap(r.files, task.files);
      if (clash) break;
    }
    if (clash) {
      waiting.push({ taskId: task.id, reason: `files: ${clash}` });
      continue;
    }
    return { task, waiting };
  }
  return { waiting };
}

/** A queued dependency that finished without succeeding, if any (the task must then be skipped). */
export function failedDependency(task: Task, finished: ReadonlyMap<string, string>, queued: ReadonlySet<string>): string | undefined {
  return (task.after ?? []).find((id) => queued.has(id) && finished.has(id) && finished.get(id) !== 'done');
}

export interface DependencyProblems {
  /** `After:` ids that are not tasks of this change. */
  unknown: string[];
  /** `After:` ids of open tasks that were not selected for this run (treated as satisfied). */
  unselectedOpen: string[];
  /** Cycles among the queued tasks, each as a list of task ids. */
  cycles: string[][];
}

export function dependencyProblems(queue: Task[], allTasks: Task[]): DependencyProblems {
  const byId = new Map(allTasks.map((t) => [t.id, t]));
  const queued = new Set(queue.map((t) => t.id));
  const unknown = new Set<string>();
  const unselectedOpen = new Set<string>();
  for (const t of queue) {
    for (const id of t.after ?? []) {
      const dep = byId.get(id);
      if (!dep) unknown.add(id);
      else if (!queued.has(id) && !dep.done) unselectedOpen.add(id);
    }
  }

  // Strongly connected components (Tarjan) over edges task -> dependency, within the queue.
  const edges = new Map(queue.map((t) => [t.id, (t.after ?? []).filter((id) => queued.has(id))]));
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];
  let counter = 0;
  const visit = (v: string): void => {
    index.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
    for (const w of edges.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
    }
    if (low.get(v) === index.get(v)) {
      const component: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        component.push(w);
      } while (w !== v);
      if (component.length > 1 || (edges.get(v) ?? []).includes(v)) cycles.push(component.reverse());
    }
  };
  for (const t of queue) if (!index.has(t.id)) visit(t.id);
  return { unknown: [...unknown], unselectedOpen: [...unselectedOpen], cycles };
}
