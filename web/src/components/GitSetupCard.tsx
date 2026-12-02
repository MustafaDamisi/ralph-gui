import { useCallback, useEffect, useState } from 'react';
import type { Api, InitialCommitPreview } from '../api.js';

const MAX_LISTED = 200;

/** Turns a plain folder into a git repo, then makes a reviewed first commit. */
export function GitSetupCard({ api, isRepo, onDone }: { api: Api; isRepo: boolean; onDone: () => void }) {
  const [repo, setRepo] = useState(isRepo);
  const [preview, setPreview] = useState<InitialCommitPreview>();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const loadPreview = useCallback(async () => {
    try {
      setPreview(await api.gitPreview());
      setError(undefined);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [api]);

  useEffect(() => {
    if (repo) void loadPreview();
  }, [repo, loadPreview]);

  async function init(): Promise<void> {
    setBusy(true);
    setError(undefined);
    try {
      await api.gitInit();
      setRepo(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function commit(): Promise<void> {
    if (!preview) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.gitInitialCommit({
        ...(preview.identity ? {} : { name: name.trim(), email: email.trim() }),
        ...(preview.suspicious.length > 0 ? { confirmSuspicious: checked } : {}),
      });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const needsIdentity = preview !== undefined && preview.identity === null;
  const ready = preview !== undefined && (!needsIdentity || (name.trim() !== '' && email.includes('@'))) && (preview.suspicious.length === 0 || checked);

  return (
    <div className="git-setup">
      {!repo ? (
        <>
          <p>Review and undo need git. Initializing creates a <code>main</code> branch and a <code>.gitignore</code>; nothing is committed yet.</p>
          <button type="button" className="primary" disabled={busy} onClick={() => void init()}>
            Initialize git
          </button>
        </>
      ) : !preview ? (
        !error && <p className="muted">Checking what the first commit would contain…</p>
      ) : (
        <>
          <p>
            The first commit will contain <strong>{preview.files.length}</strong> file(s):
          </p>
          <ul className="commit-files">
            {preview.files.slice(0, MAX_LISTED).map((f) => (
              <li key={f} className={preview.suspicious.includes(f) ? 'suspicious' : ''}>
                <code>{f}</code>
                {preview.suspicious.includes(f) && <span className="pill pill-failed">may contain secrets</span>}
              </li>
            ))}
            {preview.files.length > MAX_LISTED && <li className="muted">…and {preview.files.length - MAX_LISTED} more</li>}
          </ul>
          {needsIdentity && (
            <div className="identity">
              <label className="field">
                <span>Name</span>
                <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label className="field">
                <span>Email</span>
                <input type="text" value={email} onChange={(e) => setEmail(e.target.value)} />
              </label>
            </div>
          )}
          {preview.suspicious.length > 0 && (
            <label className="check">
              <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
              I checked these files
            </label>
          )}
          <button type="button" className="primary" disabled={!ready || busy} onClick={() => void commit()}>
            Make first commit
          </button>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
