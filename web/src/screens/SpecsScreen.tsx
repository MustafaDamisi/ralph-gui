import { useCallback, useEffect, useState } from 'react';
import type { Api, SpecDetails, SpecSummary } from '../api.js';

/** Read-only browser for openspec/specs/. Specs change only by archiving a change. */
export function SpecsScreen({ api, visible }: { api: Api; visible: boolean }) {
  const [specs, setSpecs] = useState<SpecSummary[]>();
  const [selected, setSelected] = useState<string>();
  const [detail, setDetail] = useState<SpecDetails & { content: string }>();
  const [showMarkdown, setShowMarkdown] = useState(false);
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    try {
      setSpecs(await api.listSpecs());
      setError(undefined);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [api]);

  useEffect(() => {
    if (visible) void load();
  }, [visible, load]);

  async function select(domain: string): Promise<void> {
    setSelected(domain);
    setDetail(undefined);
    try {
      setDetail(await api.getSpec(domain));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (error && !specs) return <p className="error">{error}</p>;
  if (!specs) return <p className="muted">Loading specs…</p>;
  if (specs.length === 0) return <p className="empty">No specs yet. They appear here when a change is archived.</p>;

  return (
    <div className="screen specs split">
      <ul className="card spec-list" aria-label="Spec domains">
        {specs.map((s) => (
          <li key={s.domain} className={selected === s.domain ? 'current' : ''}>
            <button type="button" className="link" onClick={() => void select(s.domain)}>
              <strong>{s.domain}</strong>{' '}
              <span className="muted">
                {s.requirementCount} req · {s.scenarioCount} scen
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="card spec-detail">
        {error && <p className="error">{error}</p>}
        {!selected && <p className="muted">Select a domain.</p>}
        {selected && !detail && !error && <p className="muted">Loading…</p>}
        {detail && (
          <>
            <header className="file-head">
              <h3>{detail.domain}</h3>
              <label>
                <input type="checkbox" checked={showMarkdown} onChange={() => setShowMarkdown((v) => !v)} /> Show markdown
              </label>
            </header>
            {detail.purpose && <p>{detail.purpose}</p>}
            {showMarkdown ? (
              <pre className="log small">{detail.content}</pre>
            ) : (
              <ol className="requirements">
                {detail.requirements.map((r) => (
                  <li key={r.name}>
                    <strong>{r.name}</strong>
                    <ul>
                      {r.scenarios.map((sc) => (
                        <li key={sc}>{sc}</li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ol>
            )}
          </>
        )}
      </div>
    </div>
  );
}
