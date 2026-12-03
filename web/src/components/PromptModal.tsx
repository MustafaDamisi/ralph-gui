import { useEffect, useState } from 'react';

interface Props {
  title: string;
  /** Loads the exact prompt (from the preview endpoints). */
  load: () => Promise<string>;
  onClose: () => void;
}

/** Read-only view of the prompt Claude will get, with Copy. Esc closes it. */
export function PromptModal({ title, load, onClose }: Props) {
  const [prompt, setPrompt] = useState<string>();
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    load().then(
      (p) => {
        if (!cancelled) setPrompt(p);
      },
      (err: Error) => {
        if (!cancelled) setError(err.message);
      },
    );
    return () => {
      cancelled = true;
    };
    // load is a fresh closure per render; fetch once per opening.
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function copy(): Promise<void> {
    if (prompt === undefined) return;
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
    } catch (err) {
      setError(`Copy failed: ${(err as Error).message}`);
    }
  }

  return (
    <div className="modal-backdrop">
      <div className="card modal" role="dialog" aria-modal="true" aria-label={title}>
        <h3>{title}</h3>
        {prompt === undefined && !error && <p className="muted">Building the prompt…</p>}
        {prompt !== undefined && (
          <pre className="prompt-text" aria-label="Prompt">
            {prompt}
          </pre>
        )}
        {error && <p className="error">{error}</p>}
        <p className="actions">
          <button type="button" disabled={prompt === undefined} onClick={() => void copy()}>
            {copied ? 'Copied' : 'Copy'}
          </button>{' '}
          <button type="button" onClick={onClose}>
            Close
          </button>
        </p>
      </div>
    </div>
  );
}
