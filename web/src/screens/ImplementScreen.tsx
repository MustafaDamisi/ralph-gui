import { useCallback, useEffect, useState } from 'react';
import type { Api, ChangeInfo, RunMode, WorkspaceInfo } from '../api.js';
import { ArchiveDialog } from '../components/ArchiveDialog.js';
import { LogPanel } from '../components/LogPanel.js';
import { useRun, type TaskRunStatus } from '../runState.js';

type DisplayStatus = TaskRunStatus | 'open';

interface Props {
  api: Api;
  change: string | undefined;
  config: WorkspaceInfo['config'];
  attachRunId?: string | undefined;
  /** Called when a run finishes (the workspace may now have a pending review). */
  onRunFinished?: () => void;
}

export function ImplementScreen({ api, change, config, attachRunId, onRunFinished }: Props) {
  const [details, setDetails] = useState<ChangeInfo>();
  const [loadError, setLoadError] = useState<string>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<RunMode>('single');
  const [archiving, setArchiving] = useState(false);

  const load = useCallback(
    async (keepSelection: boolean) => {
      if (!change) return;
      try {
        const c = await api.getChange(change);
        setDetails(c);
        setLoadError(undefined);
        if (!keepSelection) setSelected(new Set(c.tasks.filter((t) => !t.done).map((t) => t.id)));
        else setSelected((prev) => new Set(c.tasks.filter((t) => !t.done && prev.has(t.id)).map((t) => t.id)));
      } catch (err) {
        setLoadError((err as Error).message);
      }
    },
    [api, change],
  );

  const run = useRun(api, () => {
    void load(true);
    onRunFinished?.();
  });
  const { attach } = run;

  useEffect(() => {
    setDetails(undefined);
    void load(false);
  }, [load]);

  useEffect(() => {
    if (attachRunId) attach(attachRunId);
  }, [attachRunId, attach]);

  if (!change) return <p className="empty">No change selected. Create one on the Plan tab.</p>;
  if (loadError) return <p className="error">{loadError}</p>;
  if (!details) return <p className="muted">Loading tasks…</p>;

  const statusOf = (id: string, done: boolean): DisplayStatus => run.state.taskStatus[id] ?? (done ? 'done' : 'open');
  const selectedIds = details.tasks.filter((t) => selected.has(t.id)).map((t) => t.id);
  const toggle = (id: string): void =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  let lastSection: string | undefined;

  return (
    <div className="screen implement">
      <div className="toolbar card">
        <fieldset className="modes" disabled={run.running}>
          <legend>Mode</legend>
          <label>
            <input type="radio" name="mode" value="single" checked={mode === 'single'} onChange={() => setMode('single')} />
            Single pass
          </label>
          <label>
            <input type="radio" name="mode" value="loop" checked={mode === 'loop'} onChange={() => setMode('loop')} />
            Loop until green
          </label>
        </fieldset>
        <p className="hint muted">
          {mode === 'single'
            ? 'One Claude run per task, then validators once. No retries.'
            : `Retries each task with the failing output until validators pass (max ${config.maxAttemptsPerTask} attempts, $${config.runBudgetUsd} budget).`}
        </p>
        <div className="actions">
          <button
            type="button"
            className="primary"
            disabled={run.running || selectedIds.length === 0}
            onClick={() => void run.start(() => api.startRun(change, selectedIds, mode))}
          >
            Run
          </button>
          {run.running && (
            <button type="button" className="danger" onClick={() => void run.stop()}>
              Stop
            </button>
          )}
          <button type="button" disabled={run.running} onClick={() => setArchiving(true)}>
            Archive change
          </button>
        </div>
        <dl className="stats">
          <div>
            <dt>Attempt</dt>
            <dd>{run.state.attempt > 0 ? `${run.state.attempt}${mode === 'loop' ? ` / ${config.maxAttemptsPerTask}` : ''}` : '–'}</dd>
          </div>
          <div>
            <dt>Cost</dt>
            <dd>${run.state.totalCostUsd.toFixed(2)}</dd>
          </div>
          {run.state.finished && (
            <div>
              <dt>Result</dt>
              <dd className={`pill pill-${run.state.finished.status}`}>{run.state.finished.status.replace('_', ' ')}</dd>
            </div>
          )}
        </dl>
      </div>
      {run.error && <p className="error">{run.error}</p>}
      {archiving && (
        <ArchiveDialog
          api={api}
          change={change}
          onClose={() => setArchiving(false)}
          onArchived={() => {
            setArchiving(false);
            onRunFinished?.();
          }}
        />
      )}

      <div className="split">
        <ul className="tasks card" aria-label="Tasks">
          {details.tasks.length === 0 && <li className="muted">No tasks found in tasks.md.</li>}
          {details.tasks.map((t) => {
            const header = t.section !== lastSection ? t.section : undefined;
            lastSection = t.section;
            const status = statusOf(t.id, t.done);
            return (
              <li key={t.id} data-testid={`task-${t.id}`} className={`task ${run.state.currentTask === t.id && run.running ? 'current' : ''}`}>
                {header && <div className="section">{header}</div>}
                <label className="task-row">
                  <input
                    type="checkbox"
                    aria-label={`Select ${t.id}`}
                    checked={selected.has(t.id)}
                    disabled={t.done || run.running}
                    onChange={() => toggle(t.id)}
                  />
                  <span className={`box ${t.done ? 'checked' : ''}`} aria-label={t.done ? 'checked' : 'unchecked'}>
                    {t.done ? '✓' : ''}
                  </span>
                  <span className="task-id">{t.id}</span>
                  <span className="task-title">{t.title}</span>
                  <span className={`pill pill-${status}`}>{status}</span>
                </label>
              </li>
            );
          })}
        </ul>
        <LogPanel lines={run.state.logs} label="Claude output" />
      </div>
    </div>
  );
}
