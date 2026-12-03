import { useEffect, useState } from 'react';
import type { Api, RunEvent, RunSummary } from '../api.js';
import { initialRunState, reduceRunEvent, type RunState } from '../runState.js';
import { LogPanel } from './LogPanel.js';
import { TruncatedNotice } from './TruncatedNotice.js';

const TRUNCATION_MARKS = ['…(output truncated)', '...(truncated)'];

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined) return '–';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

const usd = (n: number): string => `$${n.toFixed(2)}`;
const tokens = (i?: number, o?: number): string => (i === undefined && o === undefined ? '–' : `${i ?? '–'} in / ${o ?? '–'} out`);

interface Props {
  api: Api;
  run: RunSummary;
  /** Called after the run was deleted. */
  onDeleted: () => void;
}

/** One run: task breakdown, validator failures, reviewer verdicts, log replay and Delete. */
export function RunDetail({ api, run, onDeleted }: Props) {
  const [events, setEvents] = useState<RunEvent[]>();
  const [replay, setReplay] = useState<RunState>();
  const [error, setError] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const [cut, setCut] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    setEvents(undefined);
    setReplay(undefined);
    setConfirming(false);
    api
      .getRunLog(run.id)
      .then((res) => {
        if (cancelled) return;
        setEvents(res.events);
        setReplay(res.events.reduce(reduceRunEvent, initialRunState));
        setCut(res.truncated ? (res.fullUrl ?? '') : undefined);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [api, run.id]);

  async function remove(): Promise<void> {
    try {
      await api.deleteRun(run.id);
      onDeleted();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const failures = (events ?? []).filter((e): e is Extract<RunEvent, { type: 'validator_result' }> => e.type === 'validator_result' && !e.passed);
  const reviews = (events ?? []).filter((e): e is Extract<RunEvent, { type: 'review_result' }> => e.type === 'review_result');

  return (
    <section className="card run-detail" aria-label={`Run ${run.id}`}>
      <h3>
        Run <code>{run.id}</code> <span className={`pill pill-${run.status}`}>{run.status.replace('_', ' ')}</span>
      </h3>
      <p className="muted">
        {run.kind}
        {run.change ? ` · ${run.change}` : ''} · {run.model ?? 'default'} · {usd(run.totalCostUsd)} · {formatDuration(run.durationMs)}
        {run.inputTokens !== undefined || run.outputTokens !== undefined ? ` · ${tokens(run.inputTokens, run.outputTokens)} tokens` : ''}
      </p>

      {run.tasksBreakdown.length > 0 && (
        <table className="breakdown" aria-label="Task breakdown">
          <thead>
            <tr>
              <th>Task</th>
              <th>Status</th>
              <th>Attempts</th>
              <th>Cost</th>
              <th>Duration</th>
              <th>Tokens</th>
            </tr>
          </thead>
          <tbody>
            {run.tasksBreakdown.map((t) => (
              <tr key={t.taskId}>
                <td>
                  <strong>{t.taskId}</strong> {t.title}
                </td>
                <td>
                  <span className={`pill pill-${t.status}`}>{t.status}</span>
                </td>
                <td>{t.attempts}</td>
                <td>{usd(t.costUsd)}</td>
                <td>{formatDuration(t.durationMs)}</td>
                <td>{tokens(t.inputTokens, t.outputTokens)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {failures.length > 0 && (
        <details>
          <summary>Validator failures ({failures.length})</summary>
          {failures.map((f, i) => (
            <div key={i} className="failure">
              <p>
                <strong>{f.id}</strong>
                {f.taskId ? ` · task ${f.taskId}` : ''} <code>{f.command}</code>
              </p>
              {TRUNCATION_MARKS.some((m) => f.output.startsWith(m)) && <p className="warn-text">Output truncated</p>}
              <pre>{f.output}</pre>
            </div>
          ))}
        </details>
      )}

      {reviews.length > 0 && (
        <ul className="reviews" aria-label="Reviewer verdicts">
          {reviews.map((r, i) => (
            <li key={i}>
              {r.taskId} (attempt {r.attempt}): <strong>{r.verdict.replace('_', ' ')}</strong> — {r.summary}
            </li>
          ))}
        </ul>
      )}

      {error && <p className="error">{error}</p>}
      {cut !== undefined && <TruncatedNotice fullUrl={cut || undefined} />}
      {replay ? <LogPanel lines={replay.logs} label="Run output" /> : !error && <p className="muted">Loading run…</p>}

      {confirming ? (
        <p className="confirm">
          Delete this run's log? Branches, commits and review sessions are not touched.{' '}
          <button type="button" className="danger" onClick={() => void remove()}>
            Yes, delete
          </button>{' '}
          <button type="button" onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </p>
      ) : (
        <p className="actions">
          <button type="button" onClick={() => setConfirming(true)}>
            Delete run
          </button>
        </p>
      )}
    </section>
  );
}
