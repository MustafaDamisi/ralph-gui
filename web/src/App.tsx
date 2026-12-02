import { useCallback, useEffect, useMemo, useState } from 'react';
import { createApi, type Api, type WorkspaceInfo } from './api.js';
import { ImplementScreen } from './screens/ImplementScreen.js';
import { PlanScreen } from './screens/PlanScreen.js';
import { ValidateScreen } from './screens/ValidateScreen.js';

export const TABS = ['Plan', 'Implement', 'Validate'] as const;
export type Tab = (typeof TABS)[number];

export function App({ api: injected }: { api?: Api }) {
  const api = useMemo(() => injected ?? createApi(), [injected]);
  const [workspace, setWorkspace] = useState<WorkspaceInfo>();
  const [error, setError] = useState<string>();
  const [change, setChange] = useState<string>();
  const [tab, setTab] = useState<Tab>('Implement');
  const [initializing, setInitializing] = useState(false);
  // An already-active run found on first load (e.g. after a page refresh) is re-attached once.
  const [initialRun, setInitialRun] = useState<WorkspaceInfo['activeRun']>(null);

  const refresh = useCallback(
    async (select?: string) => {
      try {
        const ws = await api.getWorkspace();
        setWorkspace(ws);
        setError(undefined);
        setChange((current) => {
          if (select && ws.changes.includes(select)) return select;
          if (current && ws.changes.includes(current)) return current;
          return ws.changes[0];
        });
        return ws;
      } catch (err) {
        setError((err as Error).message);
        return undefined;
      }
    },
    [api],
  );

  useEffect(() => {
    void refresh().then((ws) => {
      if (!ws) return;
      if (ws.changes.length === 0) setTab('Plan');
      if (ws.activeRun) {
        setInitialRun(ws.activeRun);
        setTab(ws.activeRun.kind === 'plan' ? 'Plan' : ws.activeRun.kind === 'validate' ? 'Validate' : 'Implement');
      }
    });
  }, [refresh]);

  async function initialize(): Promise<void> {
    setInitializing(true);
    try {
      setWorkspace(await api.initWorkspace());
      setTab('Plan');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setInitializing(false);
    }
  }

  const attachFor = (kind: 'plan' | 'implement' | 'validate'): string | undefined =>
    initialRun && initialRun.kind === kind ? initialRun.id : undefined;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            ◆
          </span>
          Ralph GUI
        </div>
        {workspace && (
          <div className="workspace">
            <code className="root" title="Workspace root">
              {workspace.root}
            </code>
            {workspace.hasOpenSpec && (
              <label className="change-select">
                <span>Change</span>
                <select value={change ?? ''} onChange={(e) => setChange(e.target.value || undefined)} disabled={workspace.changes.length === 0}>
                  {workspace.changes.length === 0 && <option value="">(none yet)</option>}
                  {workspace.changes.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
      </header>

      <main>
        {error && <p className="error">{error}</p>}
        {!workspace && !error && <p className="muted">Loading workspace…</p>}

        {workspace && !workspace.hasOpenSpec && (
          <div className="card init">
            <h2>No OpenSpec folder yet</h2>
            <p>
              This repository has no <code>openspec/</code> folder. Initializing creates <code>openspec/specs</code>,{' '}
              <code>openspec/changes</code>, <code>openspec/archive</code> and a <code>project.md</code> stub. Your source code is not touched.
            </p>
            <button type="button" className="primary" onClick={() => void initialize()} disabled={initializing}>
              Initialize OpenSpec
            </button>
          </div>
        )}

        {workspace && workspace.hasOpenSpec && (
          <>
            <nav className="tabs" role="tablist" aria-label="Workflow">
              {TABS.map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  id={`tab-${t}`}
                  aria-selected={tab === t}
                  aria-controls={`panel-${t}`}
                  className={tab === t ? 'active' : ''}
                  onClick={() => setTab(t)}
                >
                  {t}
                </button>
              ))}
            </nav>
            {/* Panels stay mounted so a running stream survives switching tabs. */}
            <section role="tabpanel" id="panel-Plan" aria-labelledby="tab-Plan" hidden={tab !== 'Plan'}>
              <PlanScreen
                api={api}
                change={change}
                attachRunId={attachFor('plan')}
                onChangeCreated={(name) => {
                  void refresh(name);
                }}
              />
            </section>
            <section role="tabpanel" id="panel-Implement" aria-labelledby="tab-Implement" hidden={tab !== 'Implement'}>
              <ImplementScreen api={api} change={change} config={workspace.config} attachRunId={attachFor('implement')} />
            </section>
            <section role="tabpanel" id="panel-Validate" aria-labelledby="tab-Validate" hidden={tab !== 'Validate'}>
              <ValidateScreen api={api} validators={workspace.config.validators} attachRunId={attachFor('validate')} />
            </section>
          </>
        )}
      </main>
    </div>
  );
}
