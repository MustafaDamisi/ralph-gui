import { useEffect, useState } from 'react';
import type { Api, ChangeInfo } from '../api.js';

/** The first non-heading lines of a proposal, for a short preview. */
function firstLines(proposal: string | null, n = 3): string[] {
  if (!proposal) return [];
  return proposal
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'))
    .slice(0, n);
}

/** After a plan run: what was created, with an "Open in editor" button (never opened automatically). */
export function PlanSummary({ api, changes }: { api: Api; changes: string[] }) {
  const [details, setDetails] = useState<ChangeInfo[]>([]);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    Promise.all(changes.map((c) => api.getChange(c))).then(
      (d) => {
        if (!cancelled) setDetails(d);
      },
      (err: Error) => {
        if (!cancelled) setError(err.message);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, changes]);

  async function openEditor(): Promise<void> {
    try {
      await api.openIn('editor');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="plan-summary">
      {details.map((c) => (
        <section key={c.name} className="card" aria-label={`Plan summary ${c.name}`}>
          <h3>
            <code>{c.name}</code>
          </h3>
          {firstLines(c.proposal).map((l, i) => (
            <p key={i} className="muted">
              {l}
            </p>
          ))}
          <p>
            {c.tasks.length} task{c.tasks.length === 1 ? '' : 's'}
            {c.specs.length > 0 ? ` · spec files: ${c.specs.map((s) => s.path).join(', ')}` : ' · no spec files'}
          </p>
          <p className="actions">
            <button type="button" onClick={() => void openEditor()}>
              Open in editor
            </button>
          </p>
        </section>
      ))}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
