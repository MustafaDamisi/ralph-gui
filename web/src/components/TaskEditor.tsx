import { useState } from 'react';
import type { Api, TaskEditResult, TaskInfo } from '../api.js';

interface Props {
  api: Api;
  change: string;
  task: TaskInfo;
  /** Ids of tasks whose After: hint names this task. */
  dependents: string[];
  disabled: boolean;
  onChanged: (result: TaskEditResult) => void;
}

/** The expanded view of one task on Implement: its body, Edit, Up/Down and Delete. */
export function TaskEditor({ api, change, task, dependents, disabled, onChanged }: Props) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(task.title);
  const [body, setBody] = useState(task.body);
  const [confirm, setConfirm] = useState<0 | 1 | 2>(0);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function act(call: () => Promise<TaskEditResult>): Promise<void> {
    setBusy(true);
    setError(undefined);
    try {
      onChanged(await call());
      setEditing(false);
      setConfirm(0);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const off = disabled || busy;
  return (
    <div className="task-editor">
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => api.updateTask(change, task.id, { title, body }));
          }}
        >
          <label className="field wide">
            <span>Title</span>
            <input aria-label={`Title of ${task.id}`} value={title} disabled={off} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="field wide">
            <span>Body</span>
            <textarea aria-label={`Body of ${task.id}`} rows={6} spellCheck={false} value={body} disabled={off} onChange={(e) => setBody(e.target.value)} />
            <span className="muted">Indented lines under the task, including **Files:** and **After:** hints.</span>
          </label>
          <p className="actions">
            <button type="submit" className="primary" disabled={off || title.trim() === ''}>
              Save
            </button>{' '}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setTitle(task.title);
                setBody(task.body);
              }}
            >
              Cancel
            </button>
          </p>
        </form>
      ) : (
        <>
          {task.body.trim() !== '' ? <pre className="task-body">{task.body}</pre> : <p className="muted">No details.</p>}
          {confirm === 0 && (
            <p className="actions">
              <button type="button" disabled={off} onClick={() => setEditing(true)}>
                Edit
              </button>{' '}
              <button type="button" aria-label={`Move ${task.id} up`} disabled={off} onClick={() => void act(() => api.moveTask(change, task.id, 'up'))}>
                ↑ Up
              </button>{' '}
              <button type="button" aria-label={`Move ${task.id} down`} disabled={off} onClick={() => void act(() => api.moveTask(change, task.id, 'down'))}>
                ↓ Down
              </button>{' '}
              <button type="button" className="danger" disabled={off || task.done} title={task.done ? 'Done tasks cannot be deleted' : undefined} onClick={() => setConfirm(1)}>
                Delete
              </button>
            </p>
          )}
          {confirm === 1 && (
            <p className="confirm">
              Delete task {task.id}?{' '}
              <button type="button" className="danger" disabled={off} onClick={() => (dependents.length > 0 ? setConfirm(2) : void act(() => api.deleteTask(change, task.id)))}>
                Yes, delete
              </button>{' '}
              <button type="button" onClick={() => setConfirm(0)}>
                Cancel
              </button>
            </p>
          )}
          {confirm === 2 && (
            <p className="confirm warn-text">
              {dependents.join(', ')} {dependents.length === 1 ? 'depends' : 'depend'} on {task.id}. Delete anyway?{' '}
              <button type="button" className="danger" disabled={off} onClick={() => void act(() => api.deleteTask(change, task.id))}>
                Delete anyway
              </button>{' '}
              <button type="button" onClick={() => setConfirm(0)}>
                Cancel
              </button>
            </p>
          )}
        </>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
