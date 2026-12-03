import { useEffect, useState } from 'react';
import type { Api } from '../api.js';
import { useRun } from '../runState.js';
import { LogPanel } from './LogPanel.js';

interface Props {
  api: Api;
  change: string;
  onClose: () => void;
  /** Called after a successful archive (the change is gone from openspec/changes). */
  onArchived: () => void;
}

/** In-page confirmation for archiving a change; open tasks must be allowed one by one. */
export function ArchiveDialog({ api, change, onClose, onArchived }: Props) {
  const [openTasks, setOpenTasks] = useState<Array<{ id: string; title: string }>>();
  const [allowed, setAllowed] = useState<Set<string>>(new Set());
  const [loadError, setLoadError] = useState<string>();
  const [preview, setPreview] = useState<{ log: string[]; error?: string }>();
  const run = useRun(api, (finished) => {
    if (finished.status === 'completed') onArchived();
  });

  useEffect(() => {
    let cancelled = false;
    api
      .getChange(change)
      .then((c) => {
        if (!cancelled) setOpenTasks(c.tasks.filter((t) => !t.done).map((t) => ({ id: t.id, title: t.title })));
      })
      .catch((err: Error) => {
        if (!cancelled) setLoadError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [api, change]);

  // What the archive would merge into openspec/specs (computed without writing anything).
  useEffect(() => {
    let cancelled = false;
    api.previewArchive(change).then(
      (p) => {
        if (!cancelled) setPreview(p);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [api, change]);

  const finished = run.state.finished;
  const ready = openTasks !== undefined && openTasks.every((t) => allowed.has(t.id));

  return (
    <div className="card archive-dialog" role="group" aria-label={`Archive ${change}`}>
      <h3>
        Archive <code>{change}</code>
      </h3>
      <p className="muted">
        Runs the validators, merges the spec changes into <code>openspec/specs/</code> and moves the change to <code>openspec/archive/</code>. Nothing
        is committed.
      </p>
      {loadError && <p className="error">{loadError}</p>}
      {openTasks && openTasks.length > 0 && (
        <fieldset className="open-tasks">
          <legend>These tasks are still open. Allow each one to archive anyway:</legend>
          {openTasks.map((t) => (
            <label key={t.id}>
              <input
                type="checkbox"
                aria-label={`Allow ${t.id}`}
                checked={allowed.has(t.id)}
                disabled={run.running}
                onChange={() =>
                  setAllowed((prev) => {
                    const next = new Set(prev);
                    if (next.has(t.id)) next.delete(t.id);
                    else next.add(t.id);
                    return next;
                  })
                }
              />
              {t.id} {t.title}
            </label>
          ))}
        </fieldset>
      )}
      {openTasks && openTasks.length === 0 && <p>All tasks are done.</p>}
      {preview && (
        <div className="merge-preview">
          <h4>Spec changes</h4>
          {preview.error ? (
            <p className="error">{preview.error}</p>
          ) : preview.log.length === 0 ? (
            <p className="muted">No spec deltas in this change.</p>
          ) : (
            <ul aria-label="Spec changes">
              {preview.log.map((line) => (
                <li key={line}>
                  <code>{line}</code>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="actions">
        <button
          type="button"
          className="primary"
          disabled={!ready || run.running || finished?.status === 'completed'}
          onClick={() => void run.start(() => api.archiveChange(change, (openTasks ?? []).map((t) => t.id).filter((id) => allowed.has(id))))}
        >
          Archive
        </button>
        <button type="button" onClick={onClose} disabled={run.running}>
          {finished?.status === 'completed' ? 'Close' : 'Cancel'}
        </button>
      </div>
      {run.error && <p className="error">{run.error}</p>}
      {finished && finished.status !== 'completed' && <p className="error">{finished.error ?? `Archive ${finished.status}`}</p>}
      {finished?.status === 'completed' && <p className="ok">Archived. Review the spec changes with git and commit them when ready.</p>}
      {(run.running || run.state.logs.length > 0) && <LogPanel lines={run.state.logs} label="Archive output" />}
    </div>
  );
}
