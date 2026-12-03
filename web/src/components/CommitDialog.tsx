import { useEffect, useState } from 'react';
import type { Api, CommitPreview, GitStatusInfo } from '../api.js';
import { ModelPicker, modelOf, useModelChoice } from './ModelPicker.js';

interface Props {
  api: Api;
  /** Workspace root, for remembering the commit model choice. */
  root: string;
  onClose: () => void;
  onCommitted: (commit: string) => void;
}

const SUBJECT_LIMIT = 72;
const SOURCE_LABEL: Record<CommitPreview['modelSource'], string> = {
  picker: 'chosen here',
  settings: 'your AI Commit setting',
  default: 'no model set',
};

/** Commit with AI: pick files, generate a message (read-only), edit it, then commit on an explicit click. */
export function CommitDialog({ api, root, onClose, onCommitted }: Props) {
  const [status, setStatus] = useState<GitStatusInfo>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [choice, setChoice] = useModelChoice(root, 'commit');
  const [message, setMessage] = useState('');
  const [preview, setPreview] = useState<CommitPreview>();
  const [busy, setBusy] = useState<'generating' | 'committing'>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    api
      .getGitStatus()
      .then((s) => {
        if (cancelled) return;
        setStatus(s);
        setSelected(new Set(s.files.filter((f) => !f.excluded).map((f) => f.path)));
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  const files = status?.files ?? [];
  const chosen = files.filter((f) => selected.has(f.path)).map((f) => f.path);
  const picked = modelOf(choice);
  const subject = message.split(/\r?\n/)[0] ?? '';
  const usingLine = picked
    ? `Using ${picked} (${SOURCE_LABEL.picker})`
    : preview
      ? `Using ${preview.model ?? 'Claude Code default'} (${SOURCE_LABEL[preview.modelSource]})`
      : 'Using your AI Commit setting, or the Claude Code default';

  const toggle = (path: string): void =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  async function generate(): Promise<void> {
    setBusy('generating');
    setError(undefined);
    try {
      const p = await api.previewCommitMessage(chosen, picked);
      setPreview(p);
      setMessage(p.message);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(undefined);
    }
  }

  async function commit(): Promise<void> {
    setBusy('committing');
    setError(undefined);
    try {
      const { commit: hash } = await api.commitFiles(message, chosen);
      onCommitted(hash);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <div className="card dialog commit-dialog" role="dialog" aria-label="Commit with AI">
      <h3>Commit with AI</h3>
      {!status && !error && <p className="muted">Loading changes…</p>}
      {status && (
        <>
          <ul className="commit-files" aria-label="Changed files">
            {files.map((f) => (
              <li key={f.path}>
                <label>
                  <input type="checkbox" aria-label={`Include ${f.path}`} checked={selected.has(f.path)} disabled={busy !== undefined} onChange={() => toggle(f.path)} />{' '}
                  <code>{f.status}</code> {f.path}
                  {f.excluded && <span className="warn-text"> (excluded from AI preview)</span>}
                </label>
              </li>
            ))}
          </ul>
          <p className="model-line">
            <ModelPicker choice={choice} onChange={setChoice} configured={undefined} disabled={busy !== undefined} /> <span className="muted">{usingLine}</span>
          </p>
          <p>
            <button type="button" disabled={busy !== undefined || chosen.length === 0} onClick={() => void generate()}>
              {busy === 'generating' ? 'Generating…' : preview ? 'Regenerate' : 'Generate message'}
            </button>
            {preview && <span className="muted"> Last preview cost ${preview.costUsd.toFixed(4)}</span>}
          </p>
          <label className="field wide">
            <span>Message</span>
            <textarea rows={7} spellCheck={false} aria-label="Commit message" value={message} disabled={busy === 'committing'} onChange={(e) => setMessage(e.target.value)} />
            <span className={subject.length > SUBJECT_LIMIT ? 'warn-text' : 'muted'}>
              Subject: {subject.length} characters{subject.length > SUBJECT_LIMIT ? ` (over ${SUBJECT_LIMIT})` : ''}
            </span>
          </label>
          <p className="muted">Hooks will run. Nothing is committed until you click Commit.</p>
          {status.fallbackIdentity && <p className="warn-text">Git has no name or email set: this commit will be authored by "Ralph GUI &lt;ralph-gui@localhost&gt;".</p>}
        </>
      )}
      {error && <pre className="error">{error}</pre>}
      <p className="actions">
        <button type="button" className="primary" disabled={busy !== undefined || message.trim() === '' || chosen.length === 0} onClick={() => void commit()}>
          {busy === 'committing' ? 'Committing…' : 'Commit'}
        </button>{' '}
        <button type="button" disabled={busy === 'committing'} onClick={onClose}>
          Cancel
        </button>
      </p>
    </div>
  );
}
