import { useCallback, useEffect, useState } from 'react';
import type { Api, HistoryInfo } from '../api.js';
import { LogPanel } from '../components/LogPanel.js';
import { initialRunState, reduceRunEvent, type RunState } from '../runState.js';
import { formatUsd } from './OverviewScreen.js';

function formatDuration(ms: number | undefined): string {
  if (ms === undefined) return '–';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export function HistoryScreen({ api, visible }: { api: Api; visible: boolean }) {
  const [history, setHistory] = useState<HistoryInfo>();
  const [error, setError] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [replay, setReplay] = useState<RunState>();

  const load = useCallback(async () => {
    try {
      setHistory(await api.getHistory());
      setError(undefined);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [api]);

  useEffect(() => {
    if (visible) void load();
  }, [visible, load]);

  async function show(id: string): Promise<void> {
    setSelected(id);
    setReplay(undefined);
    try {
      const events = await api.getRunLog(id);
      setReplay(events.reduce(reduceRunEvent, initialRunState));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (error && !history) return <p className="error">{error}</p>;
  if (!history) return <p className="muted">Loading history…</p>;

  return (
    <div className="screen history">
      <dl className="stats card">
        <div>
          <dt>Today</dt>
          <dd>{formatUsd(history.totals.today)}</dd>
        </div>
        <div>
          <dt>Last 7 days</dt>
          <dd>{formatUsd(history.totals.last7Days)}</dd>
        </div>
        <div>
          <dt>All time</dt>
          <dd>{formatUsd(history.totals.allTime)}</dd>
        </div>
      </dl>
      {error && <p className="error">{error}</p>}
      {history.runs.length === 0 ? (
        <p className="empty">No runs yet.</p>
      ) : (
        <div className="split">
          <table className="card runs-table">
            <thead>
              <tr>
                <th>Started</th>
                <th>Kind</th>
                <th>Change</th>
                <th>Mode</th>
                <th>Model</th>
                <th>Status</th>
                <th>Duration</th>
                <th>Cost</th>
                <th>Tasks ✓/✗/⛔</th>
              </tr>
            </thead>
            <tbody>
              {history.runs.map((r) => (
                <tr key={r.id} data-testid={`run-${r.id}`} className={selected === r.id ? 'current' : ''}>
                  <td>
                    <button type="button" className="link" aria-label={`Show run ${r.id}`} onClick={() => void show(r.id)}>
                      {new Date(r.startedAt).toLocaleString()}
                    </button>
                  </td>
                  <td>{r.kind}</td>
                  <td>{r.change ?? '–'}</td>
                  <td>{r.mode ?? '–'}</td>
                  <td>{r.model ?? 'default'}</td>
                  <td>
                    <span className={`pill pill-${r.status}`}>{r.status.replace('_', ' ')}</span>
                  </td>
                  <td>{formatDuration(r.durationMs)}</td>
                  <td>{formatUsd(r.totalCostUsd)}</td>
                  <td>
                    {r.tasks.done}/{r.tasks.failed}/{r.tasks.blocked}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {selected ? (
            replay ? (
              <LogPanel lines={replay.logs} label="Run output" />
            ) : (
              <p className="muted">Loading run…</p>
            )
          ) : (
            <p className="muted">Select a run to replay its output.</p>
          )}
        </div>
      )}
    </div>
  );
}
