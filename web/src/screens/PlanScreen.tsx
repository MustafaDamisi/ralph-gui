import { useEffect, useState } from 'react';
import type { Api } from '../api.js';
import { ChangeFiles } from '../components/ChangeFiles.js';
import { LogPanel } from '../components/LogPanel.js';
import { ModelPicker, modelOf, useModelChoice } from '../components/ModelPicker.js';
import { useRun } from '../runState.js';
import { PromptModal } from '../components/PromptModal.js';
import { PlanSummary } from '../components/PlanSummary.js';
import { ConnectionLost } from '../components/ConnectionLost.js';

interface Props {
  api: Api;
  change: string | undefined;
  onChangeCreated: (name: string) => void;
  attachRunId?: string | undefined;
  root?: string;
  configuredModel?: string | undefined;
}

export function PlanScreen({ api, change, onChangeCreated, attachRunId, root = '', configuredModel }: Props) {
  const [idea, setIdea] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [modelChoice, setModelChoice] = useModelChoice(root);
  const run = useRun(api, (finished) => {
    const created = finished.newChanges?.[0];
    if (created) onChangeCreated(created);
    setReloadKey((k) => k + 1);
  });
  const { attach } = run;

  useEffect(() => {
    if (attachRunId) attach(attachRunId);
  }, [attachRunId, attach]);

  const finished = run.state.finished;
  const [viewing, setViewing] = useState(false);

  return (
    <div className="screen plan">
      <div className="card">
        <label className="field">
          <span>Idea</span>
          <textarea
            value={idea}
            onChange={(e) => setIdea(e.target.value)}
            rows={5}
            placeholder="Describe the change: what should it do, for whom, and how will we know it works?"
            disabled={run.running}
          />
        </label>
        <div className="actions">
          <button type="button" className="primary" data-shortcut="run" disabled={run.running || idea.trim() === ''} onClick={() => void run.start(() => api.startPlan(idea, modelOf(modelChoice)))}>
            Create plan
          </button>
          <button type="button" disabled={idea.trim() === ''} onClick={() => setViewing(true)}>
            View prompt
          </button>
          {run.running && (
            <button type="button" className="danger" onClick={() => void run.stop()}>
              Stop
            </button>
          )}
          <ModelPicker choice={modelChoice} onChange={setModelChoice} configured={configuredModel} disabled={run.running} />
          <span className="muted">Claude gets file tools only (no shell) and writes to openspec/changes/.</span>
        </div>
        {run.error && <p className="error">{run.error}</p>}
        <ConnectionLost run={run} />
        {viewing && <PromptModal title="Plan prompt" load={async () => (await api.previewPlanPrompt(idea)).prompt} onClose={() => setViewing(false)} />}
        {finished && finished.status === 'completed' && finished.newChanges && finished.newChanges.length > 0 && (
          <>
            <p className="ok">Created {finished.newChanges.join(', ')}. Review and edit the files below, then go to Implement.</p>
            <PlanSummary api={api} changes={finished.newChanges} />
          </>
        )}
        {finished && finished.status !== 'completed' && <p className="error">Plan run {finished.status.replace('_', ' ')}.</p>}
      </div>
      {(run.running || run.state.logs.length > 0) && <LogPanel lines={run.state.logs} label="Claude output" />}
      {change && <ChangeFiles api={api} change={change} reloadKey={reloadKey} />}
    </div>
  );
}
