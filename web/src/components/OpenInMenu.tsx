import { useState } from 'react';
import type { Api } from '../api.js';

const TARGETS = [
  { target: 'terminal', label: 'Terminal' },
  { target: 'editor', label: 'Editor' },
  { target: 'folder', label: 'Folder' },
] as const;

/** Opens the workspace in the user's own terminal, editor or file manager. */
export function OpenInMenu({ api }: { api: Api }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();

  async function launch(target: (typeof TARGETS)[number]['target']): Promise<void> {
    setError(undefined);
    try {
      await api.openIn(target);
      setOpen(false);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="open-in">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        Open in…
      </button>
      {open && (
        <div className="open-in-menu card" role="menu">
          {TARGETS.map((t) => (
            <button key={t.target} type="button" role="menuitem" onClick={() => void launch(t.target)}>
              {t.label}
            </button>
          ))}
          {error && <p className="error">{error}</p>}
        </div>
      )}
    </div>
  );
}
