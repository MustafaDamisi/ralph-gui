import { useCallback, useEffect, useRef, useState } from 'react';
import type { Api, ChangeInfo, ResumableRun, RunMode, WorkspaceInfo } from '../api.js';
import { ArchiveDialog } from '../components/ArchiveDialog.js';
import { ResumeBanner } from '../components/ResumeBanner.js';
import { ModelPicker, modelOf, useModelChoice } from '../components/ModelPicker.js';
import { LogPanel } from '../components/LogPanel.js';
import { useRun, type TaskRunStatus } from '../runState.js';

type DisplayStatus = TaskRunStatus | 'open' | 'waiting';

interface Props {
  api: Api;
  change: string | undefined;
  config: WorkspaceInfo['config'];
  attachRunId?: string | undefined;
  /** Changes whenever the app asks to (re)attach, even to the same run id (e.g. after a resume). */
  attachKey?: number;
  /** Workspace root, used to remember the model choice per repo. */
  root?: string;
  /** Effective isolation of the workspace; parallel agents need "branch". */
  isolation?: 'branch' | 'none' | undefined;
  /** Called when a run finishes (the workspace may now have a pending review). */
  onRunFinished?: () => void;
}

export function ImplementScreen({ api, change, config, attachRunId, attachKey = 0, onRunFinished, root = '', isolation = 'branch' }: Props) {
  const [details, setDetails] = useState<ChangeInfo>();
  const [loadError, setLoadError] = useState<string>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<RunMode>('single');
  const [archiving, setArchiving] = useState(false);
  const [modelChoice, setModelChoice] = useModelChoice(root);
  const [agents, setAgents] = useState(1);
  const [show, setShow] = useState('all');
  const [confirmStop, setConfirmStop] = useState(false);
  const [resumable, setResumable] = useState<ResumableRun[]>([]);

  const loadResumable = useCallback(async () => {
    try {
      setResumable(await api.listResumable());
    } catch {
      setResumable([]);
    }
  }, [api]);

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

  const afterRun = (): void => {
    setConfirmStop(false);
    void load(true);
    void loadResumable();
    onRunFinished?.();
  };
  const run = useRun(api, afterRun, afterRun);
  const { attach } = run;
  const shownRunId = useRef<string | undefined>(undefined);
  shownRunId.current = run.runId;

  useEffect(() => {
    setDetails(undefined);
    void load(false);
    void loadResumable();
  }, [load, loadResumable]);

  useEffect(() => {
    // Re-attaching to the run already shown (a resume) keeps its earlier task statuses.
    if (attachRunId) attach(attachRunId, attachRunId === shownRunId.current);
  }, [attachRunId, attachKey, attach]);

  if (!change) return <p className="empty">No change selected. Create one on the Plan tab.</p>;
  if (loadError) return <p className="error">{loadError}</p>;
  if (!details) return <p className="muted">Loading tasks…</p>;

  const statusOf = (id: string, done: boolean): DisplayStatus =>
    run.state.taskStatus[id] ?? (run.running && run.state.waiting[id] ? 'waiting' : done ? 'done' : 'open');
  const agentsInRun = run.state.agents ?? 1;
  const runningCount = Object.values(run.state.taskStatus).filter((s) => s === 'running').length;
  const selectedIds = details.tasks.filter((t) => selected.has(t.id)).map((t) => t.id);
  const toggle = (id: string): void =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // With more than one task in the output, tag lines with their task and allow filtering.
  const tasksInLog = [...new Set(run.state.entries.map((e) => e.taskId).filter((id): id is string => id !== undefined))];
  const outputLines =
    tasksInLog.length > 1
      ? run.state.entries.filter((e) => show === 'all' || e.taskId === show).map((e) => (e.taskId ? `[${e.taskId}] ${e.text}` : e.text))
      : run.state.logs;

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
        <ModelPicker choice={modelChoice} onChange={setModelChoice} configured={config.model} disabled={run.running} />
        <label className="agents" title={isolation === 'branch' ? 'Run several tasks at once, each in its own git worktree' : 'Parallel agents need git (branch isolation)'}>
          <span>Agents</span>
          <select value={isolation === 'branch' ? agents : 1} disabled={run.running || isolation !== 'branch'} onChange={(e) => setAgents(Number(e.target.value))}>
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          {isolation !== 'branch' && <span className="muted">needs git</span>}
        </label>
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
            onClick={() => void run.start(() => api.startRun(change, selectedIds, mode, modelOf(modelChoice), isolation === 'branch' ? agents : 1))}
          >
            Run
          </button>
          {run.running && !run.pausing && (
            <button type="button" onClick={() => void run.pause()}>
              Pause
            </button>
          )}
          {run.running && run.pausing && (
            <>
              <span className="muted">Pausing after the current attempt…</span>
              <button type="button" onClick={() => void run.pause(true)}>
                Pause now
              </button>
            </>
          )}
          {run.running && !confirmStop && (
            <button type="button" className="danger" onClick={() => setConfirmStop(true)}>
              Stop
            </button>
          )}
          {run.running && confirmStop && (
            <span className="confirm">
              Stop the run? The current task is rolled back and the run cannot be resumed.{' '}
              <button
                type="button"
                className="danger"
                onClick={() => {
                  setConfirmStop(false);
                  void run.stop();
                }}
              >
                Yes, stop
              </button>{' '}
              <button type="button" onClick={() => setConfirmStop(false)}>
                Cancel
              </button>
            </span>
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
          {run.running && agentsInRun > 1 && (
            <div>
              <dt>Agents</dt>
              <dd>
                Running: {runningCount} of {agentsInRun} agents
              </dd>
            </div>
          )}
          {run.state.finished && (
            <div>
              <dt>Result</dt>
              <dd className={`pill pill-${run.state.finished.status}`}>{run.state.finished.status.replace('_', ' ')}</dd>
            </div>
          )}
        </dl>
      </div>
      {run.error && <p className="error">{run.error}</p>}
      {!run.running && (
        <ResumeBanner
          api={api}
          runs={resumable.filter((r) => r.change === change)}
          onResume={(r) => run.resume(r.runId)}
          onDiscarded={() => void loadResumable()}
        />
      )}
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
                  <span className={`pill pill-${status}`} title={status === 'waiting' ? run.state.waiting[t.id] : undefined}>
                    {status}
                    {run.state.conflicts[t.id] ? ` (${run.state.conflicts[t.id]} conflict${run.state.conflicts[t.id] === 1 ? '' : 's'})` : ''}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        <div className="output">
          {tasksInLog.length > 1 && (
            <label className="show-filter">
              <span>Show</span>
              <select value={show} onChange={(e) => setShow(e.target.value)}>
                <option value="all">All</option>
                {tasksInLog.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </label>
          )}
          <LogPanel lines={outputLines} label="Claude output" />
        </div>
      </div>
    </div>
  );
}
