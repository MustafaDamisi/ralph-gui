import { useState } from 'react';
import type { Api, RecentEntry, WorkspaceInfo } from '../api.js';

interface Props {
  api: Api;
  root: string;
  onOpened: (workspace: WorkspaceInfo) => void;
}

/** The header root path; clicking it opens recent repos and a folder-path field. */
export function RepoSwitcher({ api, root, onOpened }: Props) {
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState<RecentEntry[]>([]);
  const [folder, setFolder] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function toggle(): Promise<void> {
    const next = !open;
    setOpen(next);
    setError(undefined);
    if (next) {
      try {
        setRecent(await api.getRecent());
      } catch (err) {
        setError((err as Error).message);
      }
    }
  }

  async function openPath(target: string): Promise<void> {
    if (target.trim() === '') return;
    setBusy(true);
    setError(undefined);
    try {
      const ws = await api.openWorkspace(target.trim());
      setOpen(false);
      setFolder('');
      onOpened(ws);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="repo-switcher">
      <button type="button" className="root link" title="Switch repository" aria-expanded={open} onClick={() => void toggle()}>
        <code>{root}</code> <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="switcher-panel card" role="dialog" aria-label="Switch repository">
          <h3>Recent repositories</h3>
          {recent.length === 0 && <p className="muted">No recent repositories yet.</p>}
          <ul className="recent">
            {recent.map((r) => (
              <li key={r.path}>
                <button type="button" className="link" disabled={busy} onClick={() => void openPath(r.path)}>
                  <code>{r.path}</code>
                </button>
              </li>
            ))}
          </ul>
          <form
            className="open-folder"
            onSubmit={(e) => {
              e.preventDefault();
              void openPath(folder);
            }}
          >
            <label className="field">
              <span>Folder path</span>
              <input type="text" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="C:\path\to\repo" spellCheck={false} />
            </label>
            <button type="submit" className="primary" disabled={busy || folder.trim() === ''}>
              Open
            </button>
          </form>
          {error && <p className="error">{error}</p>}
        </div>
      )}
    </div>
  );
}
