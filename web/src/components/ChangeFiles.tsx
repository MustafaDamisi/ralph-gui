import { useEffect, useState } from 'react';
import type { Api, ChangeInfo } from '../api.js';

interface FileDraft {
  path: string;
  content: string;
  saved: string;
}

function filesOf(change: ChangeInfo): FileDraft[] {
  const files: FileDraft[] = [];
  if (change.proposal !== null) files.push({ path: 'proposal.md', content: change.proposal, saved: change.proposal });
  for (const s of change.specs) files.push({ path: s.path, content: s.content, saved: s.content });
  files.push({ path: 'tasks.md', content: change.tasksMd, saved: change.tasksMd });
  return files;
}

/** Editable text areas for a change's proposal, spec deltas and tasks.md, each with Save. */
export function ChangeFiles({ api, change, reloadKey = 0 }: { api: Api; change: string; reloadKey?: number }) {
  const [files, setFiles] = useState<FileDraft[]>([]);
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    setError(undefined);
    api
      .getChange(change)
      .then((c) => {
        if (!cancelled) setFiles(filesOf(c));
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [api, change, reloadKey]);

  async function save(file: FileDraft): Promise<void> {
    setStatus((s) => ({ ...s, [file.path]: 'Saving…' }));
    try {
      await api.saveFile(change, file.path, file.content);
      setFiles((fs) => fs.map((f) => (f.path === file.path ? { ...f, saved: f.content } : f)));
      setStatus((s) => ({ ...s, [file.path]: 'Saved' }));
    } catch (err) {
      setStatus((s) => ({ ...s, [file.path]: `Error: ${(err as Error).message}` }));
    }
  }

  if (error) return <p className="error">{error}</p>;

  return (
    <div className="files">
      <h3>
        Files in <code>openspec/changes/{change}/</code>
      </h3>
      {files.map((file) => (
        <section className="file card" key={file.path}>
          <header className="file-head">
            <code>{file.path}</code>
            <span className="muted">{file.content !== file.saved ? 'Unsaved changes' : (status[file.path] ?? '')}</span>
            <button type="button" onClick={() => void save(file)} aria-label={`Save ${file.path}`} disabled={file.content === file.saved}>
              Save
            </button>
          </header>
          <textarea
            aria-label={file.path}
            spellCheck={false}
            value={file.content}
            rows={Math.min(24, Math.max(6, file.content.split('\n').length + 1))}
            onChange={(e) => {
              const value = e.target.value;
              setFiles((fs) => fs.map((f) => (f.path === file.path ? { ...f, content: value } : f)));
            }}
          />
        </section>
      ))}
    </div>
  );
}
