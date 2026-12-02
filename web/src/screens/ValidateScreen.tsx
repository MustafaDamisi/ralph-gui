import { useEffect } from 'react';
import type { Api, ValidatorInfo } from '../api.js';
import { useRun } from '../runState.js';

interface Props {
  api: Api;
  validators: ValidatorInfo[];
  attachRunId?: string | undefined;
}

export function ValidateScreen({ api, validators, attachRunId }: Props) {
  const run = useRun(api);
  const { attach } = run;

  useEffect(() => {
    if (attachRunId) attach(attachRunId);
  }, [attachRunId, attach]);

  const results = run.state.validators;
  const rows = [
    ...results,
    ...validators.filter((v) => !results.some((r) => r.id === v.id)).map((v) => ({ id: v.id, command: v.command, pending: true as const })),
  ];

  return (
    <div className="screen validate">
      <div className="card toolbar">
        <div className="actions">
          <button type="button" className="primary" disabled={run.running} onClick={() => void run.start(() => api.startValidate())}>
            Run validators
          </button>
          {run.running && (
            <button type="button" className="danger" onClick={() => void run.stop()}>
              Stop
            </button>
          )}
          <span className="muted">
            {validators.length === 0
              ? 'No validators: add typecheck/test/lint/build scripts to package.json or "validators" to .ralph/config.json.'
              : 'Runs each command in order in the repository root.'}
          </span>
        </div>
        {run.error && <p className="error">{run.error}</p>}
      </div>
      <ul className="validators" aria-label="Validator results">
        {rows.map((r) => (
          <li key={r.id} className="card validator" data-testid={`validator-${r.id}`}>
            <div className="validator-head">
              <strong>{r.id}</strong>
              <code className="muted">{r.command}</code>
              {'pending' in r ? (
                <span className={`badge ${run.running ? 'badge-running' : 'badge-idle'}`}>{run.running ? 'waiting' : 'not run'}</span>
              ) : (
                <>
                  <span className="muted">{(r.durationMs / 1000).toFixed(1)}s</span>
                  <span className={`badge ${r.passed ? 'badge-pass' : 'badge-fail'}`}>{r.passed ? 'pass' : 'fail'}</span>
                </>
              )}
            </div>
            {!('pending' in r) && (
              <details open={!r.passed}>
                <summary>Output</summary>
                <pre className="log small">{r.output || '(no output)'}</pre>
              </details>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
