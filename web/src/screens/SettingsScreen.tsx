import { useCallback, useEffect, useState } from 'react';
import type { Api, ConfigInfo, ConfigValues, ValidatorInfo } from '../api.js';
import { notificationsSupported, notifyEnabled, setNotifyEnabled } from '../signals.js';
import { LANGUAGE_NAMES, LANGUAGES, noValidatorsMessage, type KnownLanguage } from '../../../src/core/language-names.js';

interface Form {
  model: string;
  maxAttemptsPerTask: string;
  maxConflictRetries: string;
  runBudgetUsd: string;
  isolation: 'branch' | 'none';
  reviewer: 'off' | 'advisory' | 'blocking';
  reviewerModel: string;
  checkpointCommits: boolean;
  failFastValidators: boolean;
  loadMcpServers: boolean;
  /** '' = Auto (detect). */
  language: KnownLanguage | '';
  allowedTools: string;
  useDetected: boolean;
  validators: ValidatorInfo[];
}

function toForm(info: ConfigInfo): Form {
  const v = info.values;
  const d = info.defaults;
  return {
    model: v.model ?? '',
    maxAttemptsPerTask: String(v.maxAttemptsPerTask ?? d.maxAttemptsPerTask),
    maxConflictRetries: String(v.maxConflictRetries ?? d.maxConflictRetries ?? 3),
    runBudgetUsd: String(v.runBudgetUsd ?? d.runBudgetUsd),
    isolation: v.isolation ?? d.isolation,
    reviewer: v.reviewer ?? d.reviewer ?? 'off',
    reviewerModel: v.reviewerModel ?? '',
    checkpointCommits: v.checkpointCommits ?? d.checkpointCommits,
    failFastValidators: v.failFastValidators ?? d.failFastValidators ?? true,
    loadMcpServers: v.loadMcpServers ?? d.loadMcpServers ?? true,
    language: v.language ?? '',
    allowedTools: (v.allowedTools ?? d.allowedTools).join('\n'),
    useDetected: v.validators === undefined,
    validators: v.validators ?? info.detectedValidators,
  };
}

const sameList = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** Only the fields that differ from the defaults, in a fixed key order. */
export function changedValues(form: Form, defaults: ConfigInfo['defaults']): ConfigValues {
  const out: ConfigValues = {};
  const tools = form.allowedTools
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (!sameList(tools, defaults.allowedTools)) out.allowedTools = tools;
  if (form.model.trim() !== '') out.model = form.model.trim();
  if (Number(form.maxAttemptsPerTask) !== defaults.maxAttemptsPerTask) out.maxAttemptsPerTask = Number(form.maxAttemptsPerTask);
  if (Number(form.runBudgetUsd) !== defaults.runBudgetUsd) out.runBudgetUsd = Number(form.runBudgetUsd);
  if (form.checkpointCommits !== defaults.checkpointCommits) out.checkpointCommits = form.checkpointCommits;
  if (form.failFastValidators !== (defaults.failFastValidators ?? true)) out.failFastValidators = form.failFastValidators;
  if (form.loadMcpServers !== (defaults.loadMcpServers ?? true)) out.loadMcpServers = form.loadMcpServers;
  if (form.language !== '') out.language = form.language;
  if (form.isolation !== defaults.isolation) out.isolation = form.isolation;
  if (form.reviewer !== (defaults.reviewer ?? 'off')) out.reviewer = form.reviewer;
  if (form.reviewerModel.trim() !== '') out.reviewerModel = form.reviewerModel.trim();
  if (Number(form.maxConflictRetries) !== (defaults.maxConflictRetries ?? 3)) out.maxConflictRetries = Number(form.maxConflictRetries);
  if (!form.useDetected) out.validators = form.validators.map((v) => ({ id: v.id.trim(), command: v.command.trim() }));
  return out;
}

export function SettingsScreen({ api, visible, onSaved }: { api: Api; visible: boolean; onSaved: () => void }) {
  const [info, setInfo] = useState<ConfigInfo>();
  const [form, setForm] = useState<Form>();
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notify, setNotify] = useState(notifyEnabled);
  const [maintenance, setMaintenance] = useState<string>();

  const apply = useCallback((next: ConfigInfo) => {
    setInfo(next);
    setForm(toForm(next));
    setError(next.error);
  }, []);

  useEffect(() => {
    if (!visible) return;
    api
      .getConfig()
      .then(apply)
      .catch((err: Error) => setError(err.message));
  }, [api, visible, apply]);

  async function save(values: ConfigValues): Promise<void> {
    setBusy(true);
    setSaved(false);
    setError(undefined);
    try {
      apply(await api.saveConfig(values));
      setSaved(true);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!info || !form) return error ? <p className="error">{error}</p> : <p className="muted">Loading settings…</p>;
  const set = (patch: Partial<Form>): void => {
    setSaved(false);
    setForm({ ...form, ...patch });
  };

  return (
    <form
      // The server validates with the same rules as loading; browser constraint checks would only block saving.
      noValidate
      className="screen settings"
      onSubmit={(e) => {
        e.preventDefault();
        void save(changedValues(form, info.defaults));
      }}
    >
      <div className="card">
        <label className="check">
          <input
            type="checkbox"
            checked={notify}
            disabled={!notificationsSupported()}
            onChange={(e) => {
              const want = e.target.checked;
              void setNotifyEnabled(want).then(setNotify);
            }}
          />
          Notify when a run finishes{' '}
          <span className="muted">
            {notificationsSupported() ? '(this browser only; shown when the tab is in the background)' : '(this browser does not support notifications)'}
          </span>
        </label>
      </div>
      <div className="card maintenance">
        <button
          type="button"
          onClick={() =>
            void api.pruneWorktrees().then(
              (r) => setMaintenance(r.removed.length === 0 ? 'No orphan worktrees.' : `Removed ${r.removed.length} orphan worktree(s): ${r.removed.join(', ')}`),
              (err: Error) => setMaintenance(err.message),
            )
          }
        >
          Prune orphan worktrees
        </button>{' '}
        <button
          type="button"
          onClick={() =>
            void api.pruneRuns().then(
              (r) => setMaintenance(r.retentionDays === 0 ? 'retentionDays is 0: runs are kept forever.' : r.deleted.length === 0 ? `No runs older than ${r.retentionDays} days.` : `Deleted ${r.deleted.length} run log(s) older than ${r.retentionDays} days.`),
              (err: Error) => setMaintenance(err.message),
            )
          }
        >
          Prune old runs
        </button>
        {maintenance && <p className="muted" role="status">{maintenance}</p>}
      </div>
      <p className="muted">
        Saved to <code>.ralph/config.json</code> in this repository. Only values that differ from the defaults are written.
      </p>
      {info.warnings.map((w) => (
        <p key={w} className="warning">
          {w}
        </p>
      ))}
      <div className="card settings-grid">
        <label className="field">
          <span>Model</span>
          <input type="text" value={form.model} placeholder="(Claude Code default)" onChange={(e) => set({ model: e.target.value })} />
        </label>
        <label className="field">
          <span>Max attempts per task</span>
          <input type="number" min={1} step={1} value={form.maxAttemptsPerTask} onChange={(e) => set({ maxAttemptsPerTask: e.target.value })} />
        </label>
        <label className="field">
          <span>Conflict retries</span>
          <input type="number" min={0} max={10} step={1} value={form.maxConflictRetries} onChange={(e) => set({ maxConflictRetries: e.target.value })} />
        </label>
        <label className="field">
          <span>Run budget (USD)</span>
          <input type="number" min={0.01} step="any" value={form.runBudgetUsd} onChange={(e) => set({ runBudgetUsd: e.target.value })} />
        </label>
        <label className="field">
          <span>Isolation</span>
          <select value={form.isolation} onChange={(e) => set({ isolation: e.target.value as Form['isolation'] })}>
            <option value="branch">branch (review and undo)</option>
            <option value="none">none (edit in place)</option>
          </select>
        </label>
        <label className="field">
          <span>Reviewer</span>
          <select value={form.reviewer} onChange={(e) => set({ reviewer: e.target.value as Form['reviewer'] })}>
            <option value="off">Off</option>
            <option value="advisory">Advisory (report only)</option>
            <option value="blocking">Blocking (retry on serious findings)</option>
          </select>
        </label>
        <label className="field">
          <span>Reviewer model</span>
          <input type="text" value={form.reviewerModel} placeholder="(same as the run)" onChange={(e) => set({ reviewerModel: e.target.value })} />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={form.checkpointCommits}
            disabled={form.isolation === 'branch'}
            onChange={(e) => set({ checkpointCommits: e.target.checked })}
          />
          Checkpoint commits <span className="muted">(only with isolation "none"; branch mode always commits)</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={form.failFastValidators} onChange={(e) => set({ failFastValidators: e.target.checked })} />
          Stop validators at the first failure (implement runs) <span className="muted">(Validate and Archive always run all)</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={form.loadMcpServers} onChange={(e) => set({ loadMcpServers: e.target.checked })} />
          Load my MCP servers in implement and plan runs{' '}
          <span className="muted">(turn off to save their tool definitions on every Claude call; the reviewer and commit messages never load them)</span>
        </label>
        <label className="field wide">
          <span>Allowed tools</span>
          <textarea rows={8} spellCheck={false} value={form.allowedTools} onChange={(e) => set({ allowedTools: e.target.value })} />
          <span className="muted">One per line, passed to Claude as --allowedTools. Plan runs always get file tools only.</span>
        </label>
      </div>

      <div className="card">
        <p className="language-line">
          {info.detectedLanguage && info.detectedLanguage.language !== 'unknown' ? (
            <>
              Detected language: <strong>{LANGUAGE_NAMES[info.detectedLanguage.language]}</strong>
              {info.detectedLanguage.marker ? ` (from ${info.detectedLanguage.marker})` : ''}
              {info.detectedLanguage.alsoDetected.length > 0 && (
                <span className="muted"> · also detected: {info.detectedLanguage.alsoDetected.map((l) => LANGUAGE_NAMES[l]).join(', ')}</span>
              )}
            </>
          ) : (
            <span className="muted">No language detected at the repository root.</span>
          )}
        </p>
        <label className="field">
          <span>Language</span>
          <select aria-label="Language" value={form.language} onChange={(e) => set({ language: e.target.value as KnownLanguage | '' })}>
            <option value="">Auto</option>
            {LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {LANGUAGE_NAMES[l]}
              </option>
            ))}
          </select>
          <span className="muted">Picks the validators and default allowed tools. Save to re-detect the validators below.</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={form.useDetected} onChange={(e) => set({ useDetected: e.target.checked, validators: e.target.checked ? info.detectedValidators : form.validators })} />
          Use detected validators
        </label>
        {form.useDetected ? (
          <ul className="validators-readonly">
            {info.detectedValidators.length === 0 && <li className="muted">{noValidatorsMessage(info.effective?.projectLanguage ?? info.detectedLanguage?.language ?? 'unknown')}</li>}
            {info.detectedValidators.map((v) => (
              <li key={v.id}>
                <strong>{v.id}</strong> <code>{v.command}</code>
              </li>
            ))}
          </ul>
        ) : (
          <div className="validator-rows">
            {form.validators.map((v, i) => (
              <div key={i} className="validator-row">
                <input aria-label={`Validator ${i + 1} id`} value={v.id} onChange={(e) => set({ validators: form.validators.map((x, j) => (j === i ? { ...x, id: e.target.value } : x)) })} />
                <input
                  aria-label={`Validator ${i + 1} command`}
                  value={v.command}
                  onChange={(e) => set({ validators: form.validators.map((x, j) => (j === i ? { ...x, command: e.target.value } : x)) })}
                />
                <button type="button" onClick={() => set({ validators: form.validators.filter((_, j) => j !== i) })}>
                  Remove
                </button>
              </div>
            ))}
            <button type="button" onClick={() => set({ validators: [...form.validators, { id: '', command: '' }] })}>
              Add validator
            </button>
          </div>
        )}
      </div>

      {error && <p className="error">{error}</p>}
      {saved && <p className="ok">Saved.</p>}
      <div className="actions">
        <button type="submit" className="primary" disabled={busy}>
          Save
        </button>
        <button type="button" disabled={busy} onClick={() => void save({})}>
          Reset to defaults
        </button>
      </div>
    </form>
  );
}
