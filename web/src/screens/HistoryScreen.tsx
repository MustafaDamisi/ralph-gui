import { useCallback, useEffect, useState } from 'react';
import type { Api, HistoryInfo, HistoryQuery, HistoryStatsInfo } from '../api.js';
import { formatDuration, RunDetail } from '../components/RunDetail.js';
import { formatUsd } from './OverviewScreen.js';

const PAGE = 50;
const KINDS = ['implement', 'plan', 'validate', 'archive', 'commit-message'];
const STATUSES = ['completed', 'failed', 'blocked', 'budget_exceeded', 'stopped', 'error', 'paused', 'interrupted', 'running', 'incomplete'];

interface Filters {
  q: string;
  change: string;
  kind: string;
  status: string;
  model: string;
  from: string;
  to: string;
}
type SortField = 'startedAt' | 'cost' | 'duration';
interface Sort {
  field: SortField;
  dir: 'asc' | 'desc';
}

const EMPTY: Filters = { q: '', change: '', kind: '', status: '', model: '', from: '', to: '' };
const DEFAULT_SORT: Sort = { field: 'startedAt', dir: 'desc' };
const storageKey = (root: string): string => `ralph.history.${root}`;

function readSaved(root: string): { filters: Filters; sort: Sort } {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(storageKey(root)) ?? 'null') as { filters?: Partial<Filters>; sort?: Sort } | null;
    if (raw && typeof raw === 'object') {
      const sort = raw.sort && ['startedAt', 'cost', 'duration'].includes(raw.sort.field) && ['asc', 'desc'].includes(raw.sort.dir) ? raw.sort : DEFAULT_SORT;
      return { filters: { ...EMPTY, ...(raw.filters ?? {}) }, sort };
    }
  } catch {
    // ignore unreadable storage
  }
  return { filters: EMPTY, sort: DEFAULT_SORT };
}

function toQuery(filters: Filters, sort: Sort): HistoryQuery {
  const q: HistoryQuery = {};
  for (const [k, v] of Object.entries(filters) as Array<[keyof Filters, string]>) if (v.trim() !== '') q[k] = v.trim();
  if (sort.field !== DEFAULT_SORT.field || sort.dir !== DEFAULT_SORT.dir) q.sort = `${sort.field}:${sort.dir}`;
  return q;
}

const pct = (n: number | null): string => (n === null ? '–' : `${Math.round(n * 100)}%`);

export function HistoryScreen({ api, visible, root = '' }: { api: Api; visible: boolean; root?: string }) {
  const [saved] = useState(() => readSaved(root));
  const [filters, setFilters] = useState<Filters>(saved.filters);
  const [sort, setSort] = useState<Sort>(saved.sort);
  const [offset, setOffset] = useState(0);
  const [history, setHistory] = useState<HistoryInfo>();
  const [stats, setStats] = useState<HistoryStatsInfo>();
  const [options, setOptions] = useState<{ changes: string[]; models: string[] }>({ changes: [], models: [] });
  const [error, setError] = useState<string>();
  const [selected, setSelected] = useState<string>();

  const query = toQuery(filters, sort);
  const queryKey = JSON.stringify(query);
  const filtered = Object.values(filters).some((v) => v.trim() !== '');

  useEffect(() => {
    try {
      globalThis.localStorage?.setItem(storageKey(root), JSON.stringify({ filters, sort }));
    } catch {
      // storage full or disabled
    }
  }, [root, filters, sort]);

  const load = useCallback(async () => {
    const q = JSON.parse(queryKey) as HistoryQuery;
    const page: HistoryQuery = { ...q, ...(offset > 0 ? { offset } : {}) };
    try {
      setHistory(await api.getHistory(page));
      setError(undefined);
    } catch (err) {
      setError((err as Error).message);
    }
    // Stats are an extra: an older server without them just shows no strip.
    api.getHistoryStats(q).then(setStats, () => setStats(undefined));
  }, [api, queryKey, offset]);

  useEffect(() => {
    if (visible) void load();
  }, [visible, load]);

  // The choices for the Change and Model filters come from all runs, not just the filtered ones.
  useEffect(() => {
    if (!visible) return;
    api.getHistoryStats().then(
      (s) => setOptions({ changes: Object.keys(s.byChange).filter((c) => c !== '(none)').sort(), models: Object.keys(s.byModel).sort() }),
      () => undefined,
    );
  }, [api, visible]);

  const setFilter = (patch: Partial<Filters>): void => {
    setFilters((f) => ({ ...f, ...patch }));
    setOffset(0);
  };
  const toggleSort = (field: SortField): void => {
    setSort((s) => (s.field === field ? { field, dir: s.dir === 'desc' ? 'asc' : 'desc' } : { field, dir: 'desc' }));
    setOffset(0);
  };
  const sortLabel = (field: SortField, label: string) => (
    <button type="button" className="link sort" aria-label={`Sort by ${label}`} onClick={() => toggleSort(field)}>
      {label}
      {sort.field === field ? (sort.dir === 'desc' ? ' ▼' : ' ▲') : ''}
    </button>
  );

  if (error && !history) return <p className="error">{error}</p>;
  if (!history) return <p className="muted">Loading history…</p>;

  const total = history.totalCount ?? history.runs.length;
  const run = history.runs.find((r) => r.id === selected);
  const select = (name: keyof Filters, label: string, values: string[]) => (
    <label className="field">
      <span>{label}</span>
      <select aria-label={label} value={filters[name]} onChange={(e) => setFilter({ [name]: e.target.value })}>
        <option value="">All</option>
        {values.map((v) => (
          <option key={v} value={v}>
            {v.replace('_', ' ')}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="screen history">
      <div className="history-top">
        <dl className="stats card">
          <div>
            <dt>Today</dt>
            <dd>{formatUsd(history.totals.today)}</dd>
          </div>
          <div>
            <dt>Last 7 days</dt>
            <dd>{formatUsd(history.totals.last7Days)}</dd>
          </div>
          <div>
            <dt>All time</dt>
            <dd>{formatUsd(history.totals.allTime)}</dd>
          </div>
          {filters.change && history.matchCostUsd !== undefined && (
            <div>
              <dt>This change</dt>
              <dd>{formatUsd(history.matchCostUsd)}</dd>
            </div>
          )}
        </dl>
        {stats && stats.totalRuns > 0 && (
          <dl className="stats card" aria-label="Run statistics">
            <div>
              <dt>Success rate</dt>
              <dd>{pct(stats.successRate)}</dd>
            </div>
            <div>
              <dt>Avg cost / done task</dt>
              <dd>{stats.avgCostPerTask === null ? '–' : formatUsd(stats.avgCostPerTask)}</dd>
            </div>
            <div>
              <dt>Runs</dt>
              <dd>{stats.totalRuns}</dd>
            </div>
            <div>
              <dt>Cost by model</dt>
              <dd>
                {Object.entries(stats.byModel)
                  .sort((a, b) => b[1].costUsd - a[1].costUsd)
                  .slice(0, 4)
                  .map(([m, g]) => `${m} ${formatUsd(g.costUsd)}`)
                  .join(' · ')}
              </dd>
            </div>
          </dl>
        )}
      </div>

      <div className="card filters">
        <label className="field wide">
          <span>Search</span>
          <input type="search" aria-label="Search runs" placeholder="Change, run id or task title" value={filters.q} onChange={(e) => setFilter({ q: e.target.value })} />
        </label>
        {select('change', 'Change', options.changes)}
        {select('kind', 'Kind', KINDS)}
        {select('status', 'Status', STATUSES)}
        {select('model', 'Model', options.models)}
        <label className="field">
          <span>From</span>
          <input type="date" aria-label="From" value={filters.from} onChange={(e) => setFilter({ from: e.target.value })} />
        </label>
        <label className="field">
          <span>To</span>
          <input type="date" aria-label="To" value={filters.to} onChange={(e) => setFilter({ to: e.target.value })} />
        </label>
        <p className="actions">
          <a className="button" href={api.exportHistoryUrl('csv', query)} download>
            Export CSV
          </a>{' '}
          <a className="button" href={api.exportHistoryUrl('json', query)} download>
            Export JSON
          </a>
        </p>
      </div>

      {error && <p className="error">{error}</p>}
      {total === 0 ? (
        filtered ? (
          <p className="empty">
            No runs match these filters.{' '}
            <button type="button" onClick={() => setFilter(EMPTY)}>
              Clear filters
            </button>
          </p>
        ) : (
          <p className="empty">No runs yet.</p>
        )
      ) : (
        <div className="split">
          <div>
            <table className="card runs-table">
              <thead>
                <tr>
                  <th>{sortLabel('startedAt', 'Started')}</th>
                  <th>Kind</th>
                  <th>Change</th>
                  <th>Mode</th>
                  <th>Model</th>
                  <th>Status</th>
                  <th>{sortLabel('duration', 'Duration')}</th>
                  <th>{sortLabel('cost', 'Cost')}</th>
                  <th>Tasks ✓/✗/⛔</th>
                </tr>
              </thead>
              <tbody>
                {history.runs.map((r) => (
                  <tr key={r.id} data-testid={`run-${r.id}`} className={selected === r.id ? 'current' : ''}>
                    <td>
                      <button type="button" className="link" aria-label={`Show run ${r.id}`} onClick={() => setSelected(r.id)}>
                        {new Date(r.startedAt).toLocaleString()}
                      </button>
                    </td>
                    <td>{r.kind}</td>
                    <td>{r.change ?? '–'}</td>
                    <td>{r.mode ?? '–'}</td>
                    <td>{r.model ?? 'default'}</td>
                    <td>
                      <span className={`pill pill-${r.status}`}>{r.status.replace('_', ' ')}</span>
                    </td>
                    <td>{formatDuration(r.durationMs)}</td>
                    <td>{formatUsd(r.totalCostUsd)}</td>
                    <td>
                      {r.tasks.done}/{r.tasks.failed}/{r.tasks.blocked}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="pager">
              <button type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
                Prev
              </button>{' '}
              <span className="muted">
                Showing {offset + 1}–{offset + history.runs.length} of {total}
              </span>{' '}
              <button type="button" disabled={offset + history.runs.length >= total} onClick={() => setOffset(offset + PAGE)}>
                Next
              </button>
            </p>
          </div>
          {run ? (
            <RunDetail
              api={api}
              run={run}
              onDeleted={() => {
                setSelected(undefined);
                void load();
              }}
            />
          ) : (
            <p className="muted">Select a run to see its tasks, cost and output.</p>
          )}
        </div>
      )}
    </div>
  );
}
