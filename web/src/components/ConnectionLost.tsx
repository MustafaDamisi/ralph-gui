import type { UseRun } from '../runState.js';

/** Shown when a run's event stream dropped and the automatic retry failed too. */
export function ConnectionLost({ run }: { run: Pick<UseRun, 'lost' | 'reconnect'> }) {
  if (!run.lost) return null;
  return (
    <p className="error connection-lost" role="alert">
      Connection lost. The run may still be going on the server.{' '}
      <button type="button" onClick={run.reconnect}>
        Reconnect
      </button>
    </p>
  );
}
