import { useCallback, useEffect, useRef, useState } from 'react';
import type { Api, TerminalInfo } from '../api.js';
import { xtermViewFactory, type TerminalViewFactory } from '../components/TerminalView.js';

const MAX = 4;

function SessionView({ api, id, active, viewFactory, onExited }: { api: Api; id: string; active: boolean; viewFactory: TerminalViewFactory; onExited: (id: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const viewRef = useRef<Awaited<ReturnType<TerminalViewFactory>>>(undefined);

  useEffect(() => {
    let disposed = false;
    let closeStream: (() => void) | undefined;
    const el = ref.current;
    if (!el) return;
    void (async () => {
      const view = await viewFactory(el);
      if (disposed) {
        view.dispose();
        return;
      }
      viewRef.current = view;
      view.onInput((data) => void api.terminalInput(id, data).catch(() => undefined));
      view.onResize((cols, rows) => void api.terminalResize(id, cols, rows).catch(() => undefined));
      const { cols, rows } = view.size();
      void api.terminalResize(id, cols, rows).catch(() => undefined);
      closeStream = await api.openTerminalStream(id, (event) => {
        if (event.type === 'data') view.write(event.data);
        else {
          view.write(`\r\n[process exited with code ${event.code ?? 'unknown'}]\r\n`);
          onExited(id);
        }
      }, () => view.write('\r\n[Connection lost. Close this tab and open a new terminal to continue.]\r\n'));
      if (disposed) closeStream();
    })();
    return () => {
      disposed = true;
      closeStream?.();
      viewRef.current?.dispose();
      viewRef.current = undefined;
    };
  }, [api, id, viewFactory, onExited]);

  useEffect(() => {
    if (active) viewRef.current?.focus();
  }, [active]);

  return <div ref={ref} className="terminal-view" data-testid={`terminal-${id}`} hidden={!active} />;
}

export function TerminalScreen({ api, visible, viewFactory = xtermViewFactory }: { api: Api; visible: boolean; viewFactory?: TerminalViewFactory }) {
  const [sessions, setSessions] = useState<TerminalInfo[]>();
  const [activeId, setActiveId] = useState<string>();
  const [exited, setExited] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string>();
  const started = useRef(false);

  const create = useCallback(async () => {
    try {
      const t = await api.createTerminal(100, 30);
      setSessions((prev) => [...(prev ?? []), t]);
      setActiveId(t.id);
      setError(undefined);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [api]);

  useEffect(() => {
    if (!visible || started.current) return;
    started.current = true;
    void (async () => {
      try {
        const existing = await api.listTerminals();
        setSessions(existing);
        if (existing.length > 0) setActiveId(existing[0]!.id);
        else await create();
      } catch (err) {
        setSessions([]);
        setError((err as Error).message);
      }
    })();
  }, [visible, api, create]);

  const onExited = useCallback((id: string) => setExited((prev) => new Set(prev).add(id)), []);

  async function close(id: string): Promise<void> {
    try {
      if (!exited.has(id)) await api.closeTerminal(id);
    } catch {
      // already gone on the server
    }
    const next = (sessions ?? []).filter((s) => s.id !== id);
    setSessions(next);
    if (activeId === id) setActiveId(next[0]?.id);
  }

  const open = sessions ?? [];
  return (
    <div className="screen terminal">
      <div className="terminal-tabs" role="tablist" aria-label="Terminals">
        {open.map((s, i) => (
          <span key={s.id} className={`terminal-tab ${s.id === activeId ? 'active' : ''}`}>
            <button type="button" role="tab" aria-selected={s.id === activeId} onClick={() => setActiveId(s.id)}>
              Terminal {i + 1}
              {exited.has(s.id) ? ' (exited)' : ''}
            </button>
            <button type="button" className="link" aria-label={`Close terminal ${i + 1}`} onClick={() => void close(s.id)}>
              ×
            </button>
          </span>
        ))}
        <button type="button" onClick={() => void create()} disabled={sessions === undefined || open.length >= MAX}>
          New terminal
        </button>
        {open[0] && <span className="muted">in {open.find((s) => s.id === activeId)?.cwd ?? open[0].cwd}</span>}
      </div>
      {error && <p className="error">{error}</p>}
      {sessions !== undefined && open.length === 0 && !error && <p className="muted">No terminals open.</p>}
      <div className="terminal-area">
        {open.map((s) => (
          <SessionView key={s.id} api={api} id={s.id} active={s.id === activeId} viewFactory={viewFactory} onExited={onExited} />
        ))}
      </div>
    </div>
  );
}
