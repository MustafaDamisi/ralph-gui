import { useCallback, useEffect, useState } from 'react';
import type { Api, Overview, ResumableRun } from '../api.js';
import { ArchiveDialog } from '../components/ArchiveDialog.js';
import { CommitDialog } from '../components/CommitDialog.js';
import { LANGUAGE_NAMES } from '../../../src/core/language-names.js';
import { ResumeBanner } from '../components/ResumeBanner.js';
import { GitSetupCard } from '../components/GitSetupCard.js';

interface Props {
  api: Api;
  /** Reloads whenever the tab becomes visible. */
  visible: boolean;
  onOpenChange: (name: string) => void;
  onGoToReview: () => void;
  onChanged: () => void;
  /** A paused or interrupted run was resumed: show it on Implement. */
  onResumed?: (runId: string, change: string) => void;
}

export function formatUsd(n: number): string {
  return `$${n.toFixed(2)}`;
}

export function OverviewScreen({ api, visible, onOpenChange, onGoToReview, onChanged, onResumed }: Props) {
  const [data, setData] = useState<Overview>();
  const [error, setError] = useState<string>();
  const [archiving, setArchiving] = useState<string>();
  const [resumable, setResumable] = useState<ResumableRun[]>([]);
  const [resumeError, setResumeError] = useState<string>();
  const [committing, setCommitting] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api.getOverview());
      setError(undefined);
    } catch (err) {
      setError((err as Error).message);
    }
    try {
      setResumable(await api.listResumable());
    } catch {
      setResumable([]);
    }
  }, [api]);

  async function resume(r: ResumableRun): Promise<void> {
    try {
      await api.resumeRun(r.runId);
      setResumeError(undefined);
      onResumed?.(r.runId, r.change);
    } catch (err) {
      setResumeError((err as Error).message);
    }
  }

  useEffect(() => {
    if (visible) void load();
  }, [visible, load]);

  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Loading overview…</p>;
  const g = data.git;

  return (
    <div className="screen overview">
      <ResumeBanner api={api} runs={resumable} onResume={resume} onDiscarded={() => void load()} />
      {resumeError && <p className="error">{resumeError}</p>}
      <div className="grid">
        <section className="card">
          <h3>Repository</h3>
          {!g && <p className="muted">Not a git repository</p>}
          {(!g || g.lastCommits.length === 0) && (
            <GitSetupCard
              api={api}
              isRepo={g !== null}
              onDone={() => {
                onChanged();
                void load();
              }}
            />
          )}
          {g && (
            <>
              <p className="repo-line">
                <span className="pill">{g.branch ?? 'detached'}</span>
                {data.language && data.language !== 'unknown' && (
                  <>
                    {' '}
                    <span className="pill pill-language" title="Project language">
                      {LANGUAGE_NAMES[data.language]}
                    </span>
                  </>
                )}
                {g.upstream && (
                  <span className="muted">
                    {' '}
                    {g.upstream} <span title="ahead">↑{g.ahead}</span> <span title="behind">↓{g.behind}</span>
                  </span>
                )}
                <span className={g.uncommitted > 0 ? 'warn-text' : 'muted'}> · {g.uncommitted} uncommitted</span>
                {g.uncommitted > 0 && g.lastCommits.length > 0 && (
                  <>
                    {' '}
                    <button type="button" onClick={() => setCommitting(true)}>
                      Commit with AI
                    </button>
                  </>
                )}
              </p>
              {committing && (
                <CommitDialog
                  api={api}
                  root={data.root}
                  onClose={() => setCommitting(false)}
                  onCommitted={() => {
                    setCommitting(false);
                    onChanged();
                    void load();
                  }}
                />
              )}
              <ul className="commits">
                {g.lastCommits.map((c) => (
                  <li key={c.hash}>
                    <code>{c.hash.slice(0, 7)}</code> <span>{c.subject}</span>{' '}
                    <span className="muted">
                      {c.author} · {new Date(c.date).toLocaleString()}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section className="card">
          <h3>Changes</h3>
          {data.changes.length === 0 && <p className="muted">No open changes. Create one on the Plan tab.</p>}
          <ul className="changes">
            {data.changes.map((c) => (
              <li key={c.name}>
                <button type="button" className="link change-name" onClick={() => onOpenChange(c.name)}>
                  {c.name}
                </button>
                <progress max={Math.max(1, c.total)} value={c.done} aria-label={`${c.name} progress`} />
                <span className="muted">
                  {c.done}/{c.total}
                </span>
                <button type="button" aria-label={`Archive ${c.name}`} onClick={() => setArchiving(c.name)}>
                  Archive
                </button>
              </li>
            ))}
          </ul>
          {archiving && (
            <ArchiveDialog
              api={api}
              change={archiving}
              onClose={() => setArchiving(undefined)}
              onArchived={() => {
                onChanged();
                void load();
              }}
            />
          )}
        </section>

        <section className="card">
          <h3>Review</h3>
          {data.pendingReview ? (
            <p>
              <code>{data.pendingReview.branch}</code> → <code>{data.pendingReview.baseBranch}</code>{' '}
              <button type="button" onClick={onGoToReview}>
                Go to review
              </button>
            </p>
          ) : (
            <p className="muted">Nothing to review.</p>
          )}
        </section>

        <section className="card">
          <h3>Recent runs</h3>
          {data.recentRuns.length === 0 && <p className="muted">No runs yet.</p>}
          <ul className="runs">
            {data.recentRuns.map((r) => (
              <li key={r.id}>
                <span className={`pill pill-${r.status}`}>{r.status.replace('_', ' ')}</span> {r.kind}
                {r.change ? ` · ${r.change}` : ''} <span className="muted">{formatUsd(r.totalCostUsd)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
