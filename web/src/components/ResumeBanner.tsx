import { useState } from 'react';
import type { Api, ResumableRun } from '../api.js';

interface Props {
  api: Api;
  runs: ResumableRun[];
  /** Resumes the run (the caller attaches to it). */
  onResume: (run: ResumableRun) => void | Promise<void>;
  /** Called after a run's saved state was discarded. */
  onDiscarded: () => void;
  disabled?: boolean;
}

function attemptsText(run: ResumableRun): string {
  if (run.unfinished.length === 0) return 'no unfinished tasks';
  return run.unfinished.map((t) => `${t.taskId}: ${t.attemptsLeft} attempt${t.attemptsLeft === 1 ? '' : 's'} left`).join(', ');
}

/** Paused and interrupted runs with Resume / Discard (Discard asks first). */
export function ResumeBanner({ api, runs, onResume, onDiscarded, disabled = false }: Props) {
  const [confirming, setConfirming] = useState<string>();
  const [error, setError] = useState<string>();
  if (runs.length === 0) return null;

  async function discard(runId: string): Promise<void> {
    try {
      await api.discardRun(runId);
      setConfirming(undefined);
      setError(undefined);
      onDiscarded();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="resume-banner">
      {runs.map((r) => (
        <div key={r.runId} className={`card banner banner-${r.status}`} role="status">
          <p>
            <strong>
              Run of {r.change} {r.status === 'paused' ? 'is paused' : 'was interrupted'}
            </strong>{' '}
            — ${r.remainingBudgetUsd.toFixed(2)} of the budget left · {attemptsText(r)}
            {r.status === 'interrupted' && <span className="muted"> (the cost of the interrupted attempt may be missing)</span>}
          </p>
          {confirming === r.runId ? (
            <p className="confirm">
              Discard this run's saved state? Its log and commits are kept.{' '}
              <button type="button" className="danger" onClick={() => void discard(r.runId)}>
                Yes, discard
              </button>{' '}
              <button type="button" onClick={() => setConfirming(undefined)}>
                Cancel
              </button>
            </p>
          ) : (
            <p className="actions">
              <button type="button" className="primary" disabled={disabled} onClick={() => void onResume(r)}>
                Resume
              </button>{' '}
              <button type="button" disabled={disabled} onClick={() => setConfirming(r.runId)}>
                Discard
              </button>
            </p>
          )}
        </div>
      ))}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
