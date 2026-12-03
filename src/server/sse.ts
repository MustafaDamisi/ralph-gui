import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { Run, RunEvent } from '../core/events.js';

const KEEPALIVE_MS = 15_000;

/**
 * Streams a run's events as Server-Sent Events. Past events are replayed first (from
 * `Last-Event-ID + 1` when the browser reconnects), then live ones. The stream ends after
 * `run_finished` (or `run_paused`), so clients should close their EventSource when they see it.
 */
export function streamRunEvents(c: Context, run: Run): Response {
  // Resume after the last event the client saw: the browser's Last-Event-ID, or ?from=<seq> from our own retry.
  const lastId = Number.parseInt(c.req.header('last-event-id') ?? '', 10);
  const fromQuery = Number.parseInt(c.req.query('from') ?? '', 10);
  const from = Number.isFinite(lastId) ? lastId + 1 : Number.isFinite(fromQuery) && fromQuery >= 0 ? fromQuery : 0;

  return streamSSE(c, async (stream) => {
    const queue: RunEvent[] = [];
    let wake: (() => void) | undefined;
    let aborted = false;
    let finished = false;

    const unsubscribe = run.subscribe((event) => {
      queue.push(event);
      wake?.();
    }, from);
    stream.onAbort(() => {
      aborted = true;
      wake?.();
    });
    const keepalive = setInterval(() => {
      void stream.write(': keepalive\n\n').catch(() => undefined);
    }, KEEPALIVE_MS);

    try {
      while (!aborted) {
        while (queue.length > 0 && !aborted) {
          const event = queue.shift()!;
          await stream.writeSSE({ id: String(event.seq), data: JSON.stringify(event) });
          if (event.type === 'run_finished' || event.type === 'run_paused') finished = true;
        }
        if (finished) break;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
    } finally {
      clearInterval(keepalive);
      unsubscribe();
    }
  });
}
