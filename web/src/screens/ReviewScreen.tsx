import { useCallback, useEffect, useState } from 'react';
import type { Api, ReviewInfo, RunMode } from '../api.js';
import { ModelPicker, modelOf, useModelChoice } from '../components/ModelPicker.js';
import { PromptModal } from '../components/PromptModal.js';
import { TruncatedNotice } from '../components/TruncatedNotice.js';

interface Props {
  api: Api;
  /** The pending review session, if any. */
  reviewId: string | undefined;
  /** Called after an action that changes git state (reject, merge, discard). */
  onChanged: () => void;
  /** Called when a retry run starts, so the app can show its live output. */
  onRetryStarted: (runId: string) => void;
  root?: string;
  configuredModel?: string | undefined;
}

export function diffLineClass(line: string): string {
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) return 'meta';
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  return 'ctx';
}

export function ReviewScreen({ api, reviewId, onChanged, onRetryStarted, root = '', configuredModel }: Props) {
  const [session, setSession] = useState<ReviewInfo>();
  const [selected, setSelected] = useState<string>();
  const [diff, setDiff] = useState<string>();
  /** Set (to the download URL) when the server cut the diff. */
  const [diffCut, setDiffCut] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [retryFor, setRetryFor] = useState<string>();
  const [note, setNote] = useState('');
  const [retryMode, setRetryMode] = useState<RunMode>('single');
  const [viewingPrompt, setViewingPrompt] = useState<{ change: string; taskId: string }>();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [modelChoice, setModelChoice] = useModelChoice(root);

  const load = useCallback(async () => {
    if (!reviewId) {
      setSession(undefined);
      return;
    }
    try {
      setSession(await api.getReview(reviewId));
      setError(undefined);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [api, reviewId]);

  useEffect(() => {
    setSelected(undefined);
    setDiff(undefined);
    void load();
  }, [load]);

  // Reload the diff when the selected task's commit changes (e.g. after a retry).
  const selectedCommit = session?.tasks.find((t) => t.taskId === selected)?.commit;

  useEffect(() => {
    if (!reviewId || !selected) return;
    let cancelled = false;
    setDiff(undefined);
    api
      .getTaskDiff(reviewId, selected)
      .then((res) => {
        if (cancelled) return;
        setDiff(res.text);
        setDiffCut(res.truncated ? (res.fullUrl ?? '') : undefined);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [api, reviewId, selected, selectedCommit]);

  async function act(fn: () => Promise<ReviewInfo | void>, changesGit: boolean): Promise<void> {
    setBusy(true);
    setError(undefined);
    try {
      const next = await fn();
      if (next) setSession(next);
      if (changesGit) onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!reviewId) {
    return (
      <div className="screen review">
        <p className="empty">Nothing to review. Implement runs in a git repo create a review branch here.</p>
      </div>
    );
  }
  if (!session) return error ? <p className="error">{error}</p> : <p className="muted">Loading review…</p>;

  const undecided = session.tasks.filter((t) => t.decision === 'pending');
  const canMerge = session.status === 'pending' && session.tasks.length > 0 && undecided.length === 0;

  return (
    <div className="screen review">
      <div className="card toolbar">
        <div>
          <strong>
            <code>{session.branch}</code>
          </strong>{' '}
          <span className="muted">
            → <code>{session.baseBranch}</code> · {session.tasks.length} task(s), {undecided.length} to review
          </span>
        </div>
        <div className="actions">
          <button type="button" className="primary" disabled={!canMerge || busy} onClick={() => void act(() => api.mergeReview(session.id), true)}>
            Merge into {session.baseBranch}
          </button>
          {!confirmDiscard ? (
            <button type="button" className="danger" disabled={busy || session.status !== 'pending'} onClick={() => setConfirmDiscard(true)}>
              Discard run
            </button>
          ) : (
            <span className="confirm" role="group" aria-label="Confirm discard">
              Delete <code>{session.branch}</code> and all its commits?
              <button
                type="button"
                className="danger"
                disabled={busy}
                onClick={() => {
                  setConfirmDiscard(false);
                  void act(() => api.discardReview(session.id), true);
                }}
              >
                Yes, discard
              </button>
              <button type="button" onClick={() => setConfirmDiscard(false)}>
                Cancel
              </button>
            </span>
          )}
        </div>
      </div>
      {error && <p className="error">{error}</p>}

      <div className="split">
        <ul className="tasks card" aria-label="Tasks to review">
          {session.tasks.length === 0 && <li className="muted">No committed tasks yet.</li>}
          {session.tasks.map((t) => (
            <li key={t.taskId} data-testid={`review-${t.taskId}`} className={`review-task ${selected === t.taskId ? 'current' : ''}`}>
              <button type="button" className="link task-row" onClick={() => setSelected(t.taskId)} aria-label={`Show diff for ${t.taskId}`}>
                <span className="task-id">{t.taskId}</span>
                <span className="task-title">{t.title}</span>
                <span className={`pill pill-${t.decision}`}>{t.decision}</span>
              </button>
              <ul className="file-stats">
                {t.files.map((f) => (
                  <li key={f.path}>
                    <code>{f.path}</code> <span className="plus">+{f.additions}</span> <span className="minus">−{f.deletions}</span>
                  </li>
                ))}
              </ul>
              {t.review && t.review.findings.length > 0 && (
                <ul className="findings" aria-label={`Reviewer findings for ${t.taskId}`}>
                  {t.review.findings.map((f, i) => (
                    <li key={i}>
                      <span className={`pill sev-${f.severity}`}>{f.severity}</span>{' '}
                      {f.file && (
                        <code>
                          {f.file}
                          {f.line !== undefined ? `:${f.line}` : ''}
                        </code>
                      )}{' '}
                      {f.message}
                    </li>
                  ))}
                </ul>
              )}
              {session.status === 'pending' && (
                <div className="actions">
                  <button type="button" disabled={busy || t.decision !== 'pending'} onClick={() => void act(() => api.acceptTask(session.id, t.taskId), false)}>
                    Accept
                  </button>
                  <button type="button" disabled={busy || t.decision === 'rejected'} onClick={() => void act(() => api.rejectTask(session.id, t.taskId), true)}>
                    Reject
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setRetryFor(t.taskId);
                      setNote('');
                    }}
                  >
                    Retry with note
                  </button>
                </div>
              )}
              {retryFor === t.taskId && (
                <form
                  className="retry"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act(async () => {
                      const { runId } = await api.retryTask(session.id, t.taskId, note, retryMode, modelOf(modelChoice));
                      setRetryFor(undefined);
                      onRetryStarted(runId);
                    }, true);
                  }}
                >
                  <label className="field">
                    <span>Note for Claude</span>
                    <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} />
                  </label>
                  <fieldset className="modes">
                    <legend>Mode</legend>
                    <label>
                      <input type="radio" name={`retry-mode-${t.taskId}`} checked={retryMode === 'single'} onChange={() => setRetryMode('single')} />
                      Single pass
                    </label>
                    <label>
                      <input type="radio" name={`retry-mode-${t.taskId}`} checked={retryMode === 'loop'} onChange={() => setRetryMode('loop')} />
                      Loop until green
                    </label>
                  </fieldset>
                  <ModelPicker choice={modelChoice} onChange={setModelChoice} configured={configuredModel} />
                  <div className="actions">
                    <button type="submit" className="primary" disabled={busy || note.trim() === ''}>
                      Start retry
                    </button>
                    <button type="button" disabled={note.trim() === ''} onClick={() => setViewingPrompt({ change: t.change, taskId: t.taskId })}>
                      View prompt
                    </button>
                    <button type="button" onClick={() => setRetryFor(undefined)}>
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </li>
          ))}
        </ul>
        <div className="diff card" aria-label="Diff" role="region">
          {!selected && <p className="muted">Select a task to see its diff.</p>}
          {selected && diff === undefined && <p className="muted">Loading diff…</p>}
          {selected && diff !== undefined && diffCut !== undefined && <TruncatedNotice fullUrl={diffCut || undefined} what="diff" />}
          {selected &&
            diff !== undefined &&
            diff.split('\n').map((line, i) => (
              <div key={i} className={`line ${diffLineClass(line)}`}>
                {line || ' '}
              </div>
            ))}
        </div>
      </div>
      {viewingPrompt && (
        <PromptModal
          title={`Retry prompt for ${viewingPrompt.taskId}`}
          load={async () => (await api.previewRunPrompt(viewingPrompt.change, [viewingPrompt.taskId], { reviewerNote: note })).prompt}
          onClose={() => setViewingPrompt(undefined)}
        />
      )}
    </div>
  );
}
