import { useCallback, useState } from 'react';

export type ModelPreset = 'default' | 'opus' | 'sonnet' | 'haiku' | 'custom';

export interface ModelChoice {
  preset: ModelPreset;
  custom: string;
}

const PRESETS: ModelPreset[] = ['default', 'opus', 'sonnet', 'haiku', 'custom'];
/** `ralph.model.<root>` for runs; a scope gives a separate choice, e.g. `ralph.model.commit.<root>`. */
const storageKey = (root: string, scope?: string): string => (scope ? `ralph.model.${scope}.${root}` : `ralph.model.${root}`);

function readChoice(root: string, scope?: string): ModelChoice {
  try {
    const raw: unknown = JSON.parse(globalThis.localStorage?.getItem(storageKey(root, scope)) ?? 'null');
    if (raw && typeof raw === 'object' && PRESETS.includes((raw as ModelChoice).preset)) {
      return { preset: (raw as ModelChoice).preset, custom: String((raw as ModelChoice).custom ?? '') };
    }
  } catch {
    // ignore unreadable storage
  }
  return { preset: 'default', custom: '' };
}

/** The model a choice sends with a run request; undefined means "use the configured default". */
export function modelOf(choice: ModelChoice): string | undefined {
  if (choice.preset === 'default') return undefined;
  if (choice.preset === 'custom') return choice.custom.trim() || undefined;
  return choice.preset;
}

/** Model choice remembered per workspace root in localStorage. */
export function useModelChoice(root: string, scope?: string): [ModelChoice, (c: ModelChoice) => void] {
  const [choice, setChoice] = useState<ModelChoice>(() => readChoice(root, scope));
  const update = useCallback(
    (next: ModelChoice) => {
      setChoice(next);
      try {
        globalThis.localStorage?.setItem(storageKey(root, scope), JSON.stringify(next));
      } catch {
        // storage full or disabled: the choice still applies to this page
      }
    },
    [root, scope],
  );
  return [choice, update];
}

const LABELS: Record<Exclude<ModelPreset, 'default'>, string> = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', custom: 'Custom…' };

export function ModelPicker({ choice, onChange, configured, disabled }: { choice: ModelChoice; onChange: (c: ModelChoice) => void; configured?: string | undefined; disabled?: boolean }) {
  return (
    <span className="model-picker">
      <label>
        <span>Model</span>
        <select value={choice.preset} disabled={disabled} onChange={(e) => onChange({ ...choice, preset: e.target.value as ModelPreset })}>
          <option value="default">Default ({configured ?? 'Claude Code default'})</option>
          {(Object.keys(LABELS) as Array<keyof typeof LABELS>).map((p) => (
            <option key={p} value={p}>
              {LABELS[p]}
            </option>
          ))}
        </select>
      </label>
      {choice.preset === 'custom' && (
        <input
          type="text"
          aria-label="Custom model"
          placeholder="e.g. claude-opus-5-5"
          value={choice.custom}
          disabled={disabled}
          onChange={(e) => onChange({ ...choice, custom: e.target.value })}
        />
      )}
    </span>
  );
}
