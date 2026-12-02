import { vi } from 'vitest';
import { createApi, type EventSourceLike, type WorkspaceInfo, type ChangeInfo } from '../../web/src/api.js';
import type { RunEvent, RunEventBody } from '../../src/core/events.js';

export class FakeEventSource implements EventSourceLike {
  static instances: FakeEventSource[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  closed = false;
  private seq = 0;

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  close(): void {
    this.closed = true;
  }

  emit(body: RunEventBody): void {
    const event = { ...body, runId: 'r1', seq: this.seq++, ts: new Date(0).toISOString() } as RunEvent;
    this.onmessage?.({ data: JSON.stringify(event) });
  }

  static last(): FakeEventSource {
    const last = FakeEventSource.instances.at(-1);
    if (!last) throw new Error('No EventSource was created');
    return last;
  }
}

export function workspace(overrides: Partial<WorkspaceInfo> = {}): WorkspaceInfo {
  return {
    root: '/repos/demo',
    hasOpenSpec: true,
    changes: ['demo'],
    config: {
      allowedTools: ['Read'],
      maxAttemptsPerTask: 5,
      runBudgetUsd: 5,
      checkpointCommits: false,
      isolation: 'branch',
      validators: [
        { id: 'test', command: 'npm run test' },
        { id: 'lint', command: 'npm run lint' },
      ],
    },
    activeRun: null,
    ...overrides,
  };
}

export const DEMO_CHANGE: ChangeInfo = {
  name: 'demo',
  proposal: '# Proposal',
  tasksMd: '## 1. Setup\n- [ ] 1.1 First\n- [ ] 1.2 Second\n',
  tasks: [
    { id: '1.1', title: 'First', done: false, line: 1, body: '', section: '1. Setup' },
    { id: '1.2', title: 'Second', done: false, line: 2, body: '', section: '1. Setup' },
  ],
  specs: [{ path: 'specs/ui/spec.md', content: '# UI spec' }],
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** An error response for a mocked route. */
export const errorResponse = (status: number, body: unknown): Response => json(body, status);

/** A fetch mock that routes by method + path. A route may return a Response to control the status. */
export function mockFetch(routes: Record<string, unknown | ((init?: RequestInit) => unknown)>) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    if (!(key in routes)) return json({ error: `no mock for ${key}` }, 404);
    const route = routes[key];
    const value = typeof route === 'function' ? (route as (init?: RequestInit) => unknown)(init) : route;
    return value instanceof Response ? value : json(value);
  });
}

export function makeApi(routes: Record<string, unknown | ((init?: RequestInit) => unknown)>) {
  FakeEventSource.instances = [];
  const fetch = mockFetch(routes);
  const api = createApi({ fetch, EventSource: FakeEventSource });
  return { api, fetch };
}
