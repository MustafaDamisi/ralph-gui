import { useCallback, useEffect, useMemo, useState } from 'react';
import { createApi, type Api, type WorkspaceInfo } from './api.js';
import { OpenInMenu } from './components/OpenInMenu.js';
import { RepoSwitcher } from './components/RepoSwitcher.js';
import { HistoryScreen } from './screens/HistoryScreen.js';
import { ShortcutsModal } from './components/ShortcutsModal.js';
import { useShortcuts, useTheme, type Theme } from './preferences.js';
import { ImplementScreen } from './screens/ImplementScreen.js';
import { OverviewScreen } from './screens/OverviewScreen.js';
import { PlanScreen } from './screens/PlanScreen.js';
import { ReviewScreen } from './screens/ReviewScreen.js';
import { SettingsScreen } from './screens/SettingsScreen.js';
import { SpecsScreen } from './screens/SpecsScreen.js';
import { TerminalScreen } from './screens/TerminalScreen.js';
import { ValidateScreen } from './screens/ValidateScreen.js';

export const TABS = ['Overview', 'Plan', 'Implement', 'Review', 'Validate', 'History', 'Specs', 'Settings', 'Terminal'] as const;
export type Tab = (typeof TABS)[number];

const TAB_ICONS: Record<Tab, string> = {
  Overview: '◎',
  Plan: '✎',
  Implement: '▶',
  Review: '⇄',
  Validate: '✓',
  History: '◷',
  Specs: '☰',
  Settings: '⚙',
  Terminal: '⌨',
};

export function App({ api: injected }: { api?: Api }) {
  const api = useMemo(() => injected ?? createApi(), [injected]);
  const [workspace, setWorkspace] = useState<WorkspaceInfo>();
  const [error, setError] = useState<string>();
  const [change, setChange] = useState<string>();
  const [tab, setTab] = useState<Tab>('Overview');
  const [initializing, setInitializing] = useState(false);
  // A run to show live: one already active on first load (page refresh), or a retry started from Review.
  const [attach, setAttach] = useState<WorkspaceInfo['activeRun']>(null);
  // Bumped on every attach request so re-attaching to the same run id (a resume) still fires.
  const [attachKey, setAttachKey] = useState(0);
  const [theme, setTheme] = useTheme();
  const [showShortcuts, setShowShortcuts] = useState(false);
  useShortcuts(tab);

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
      if (ws?.activeRun) {
        setAttach(ws.activeRun);
        const kind = ws.activeRun.kind;
        setTab(kind === 'plan' ? 'Plan' : kind === 'validate' ? 'Validate' : kind === 'implement' ? 'Implement' : 'Overview');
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

  function opened(ws: WorkspaceInfo): void {
    setWorkspace(ws);
    setError(undefined);
    setAttach(null);
    setChange(ws.changes[0]);
    setTab('Overview');
  }

  const attachFor = (kind: 'plan' | 'implement' | 'validate'): string | undefined =>
    attach && attach.kind === kind ? attach.id : undefined;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            ◆
          </span>
          Ralph GUI
        </div>
        <div className="prefs">
          <label className="theme-select">
            <span>Theme</span>
            <select aria-label="Theme" value={theme} onChange={(e) => setTheme(e.target.value as Theme)}>
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>{' '}
          <button type="button" className="link" onClick={() => setShowShortcuts(true)}>
            Shortcuts
          </button>
        </div>
        {workspace && (
          <div className="workspace">
            <RepoSwitcher api={api} root={workspace.root} onOpened={opened} />
            <OpenInMenu api={api} />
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
            {workspace.pendingReview && (
              <span className="status-chip" title="Changes are on a review branch until you merge them">
                On branch <code>{workspace.pendingReview.branch}</code> · review pending
              </span>
            )}
            {workspace.hasOpenSpec && workspace.isolation === 'none' && (
              <span className="status-chip warn" title="Use a git repository with isolation &quot;branch&quot; to review and revert each task">
                No undo: changes are made in place
              </span>
            )}
          </div>
        )}
      </header>

      {showShortcuts && <ShortcutsModal onClose={() => setShowShortcuts(false)} />}
      {error && <p className="error page-error">{error}</p>}
      {!workspace && !error && <p className="muted page-error">Loading workspace…</p>}

      {workspace && !workspace.hasOpenSpec && (
        <main>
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
        </main>
      )}

      {workspace && workspace.hasOpenSpec && (
        <div className="shell" key={workspace.root}>
          <nav className="sidebar" role="tablist" aria-label="Workflow" aria-orientation="vertical">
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
                <span className="tab-icon" aria-hidden="true">
                  {TAB_ICONS[t]}
                </span>
                {t}
              </button>
            ))}
          </nav>
          {/* Panels stay mounted so a running stream survives switching tabs; the key resets them per repo. */}
          <main>
            <section role="tabpanel" id="panel-Overview" aria-labelledby="tab-Overview" hidden={tab !== 'Overview'}>
              <OverviewScreen
                api={api}
                visible={tab === 'Overview'}
                onOpenChange={(name) => {
                  setChange(name);
                  setTab('Implement');
                }}
                onGoToReview={() => setTab('Review')}
                onChanged={() => void refresh()}
                onResumed={(runId, name) => {
                  setChange(name);
                  setAttach({ id: runId, kind: 'implement' });
                  setAttachKey((k) => k + 1);
                  setTab('Implement');
                }}
              />
            </section>
            <section role="tabpanel" id="panel-Plan" aria-labelledby="tab-Plan" hidden={tab !== 'Plan'}>
              <PlanScreen
                api={api}
                change={change}
                attachRunId={attachFor('plan')}
                root={workspace.root}
                configuredModel={workspace.config.model}
                onChangeCreated={(name) => {
                  void refresh(name);
                }}
              />
            </section>
            <section role="tabpanel" id="panel-Implement" aria-labelledby="tab-Implement" hidden={tab !== 'Implement'}>
              <ImplementScreen
                api={api}
                change={change}
                config={workspace.config}
                attachRunId={attachFor('implement')}
                attachKey={attachKey}
                root={workspace.root}
                isolation={workspace.isolation}
                onRunFinished={() => void refresh()}
              />
            </section>
            <section role="tabpanel" id="panel-Review" aria-labelledby="tab-Review" hidden={tab !== 'Review'}>
              <ReviewScreen
                api={api}
                reviewId={workspace.pendingReview?.id}
                onChanged={() => void refresh()}
                root={workspace.root}
                configuredModel={workspace.config.model}
                onRetryStarted={(runId) => {
                  setAttach({ id: runId, kind: 'implement' });
                  setTab('Implement');
                }}
              />
            </section>
            <section role="tabpanel" id="panel-Validate" aria-labelledby="tab-Validate" hidden={tab !== 'Validate'}>
              <ValidateScreen api={api} validators={workspace.config.validators} language={workspace.config.projectLanguage} attachRunId={attachFor('validate')} />
            </section>
            <section role="tabpanel" id="panel-History" aria-labelledby="tab-History" hidden={tab !== 'History'}>
              <HistoryScreen api={api} visible={tab === 'History'} root={workspace.root} />
            </section>
            <section role="tabpanel" id="panel-Specs" aria-labelledby="tab-Specs" hidden={tab !== 'Specs'}>
              <SpecsScreen api={api} visible={tab === 'Specs'} />
            </section>
            <section role="tabpanel" id="panel-Settings" aria-labelledby="tab-Settings" hidden={tab !== 'Settings'}>
              <SettingsScreen api={api} visible={tab === 'Settings'} onSaved={() => void refresh()} />
            </section>
            <section role="tabpanel" id="panel-Terminal" aria-labelledby="tab-Terminal" hidden={tab !== 'Terminal'}>
              <TerminalScreen api={api} visible={tab === 'Terminal'} />
            </section>
          </main>
        </div>
      )}
    </div>
  );
}
