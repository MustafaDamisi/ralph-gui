import { act, cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TerminalView, TerminalViewFactory } from '../../web/src/components/TerminalView.js';
import { TerminalScreen } from '../../web/src/screens/TerminalScreen.js';
import { FakeEventSource, errorResponse, makeApi } from './helpers.js';

afterEach(cleanup);

function fakeViews() {
  const views: Array<TerminalView & { written: string[]; type(data: string): void }> = [];
  const factory: TerminalViewFactory = async () => {
    let input: (d: string) => void = () => undefined;
    const view = {
      written: [] as string[],
      write(data: string) {
        view.written.push(data);
      },
      onInput(fn: (d: string) => void) {
        input = fn;
      },
      onResize() {},
      size: () => ({ cols: 90, rows: 25 }),
      focus() {},
      dispose() {},
      type(data: string) {
        input(data);
      },
    };
    views.push(view);
    return view;
  };
  return { factory, views };
}

describe('Terminal screen', () => {
  it('New terminal sends the token; stream URL carries it; output and input flow', async () => {
    const { api, fetch } = makeApi({
      'GET /api/session': { token: 't0k' },
      'GET /api/terminals': [],
      'POST /api/terminals': { id: 't1', cwd: 'C:\\repo' },
      'POST /api/terminals/t1/resize': { ok: true },
      'POST /api/terminals/t1/input': { ok: true },
    });
    const { factory, views } = fakeViews();
    render(<TerminalScreen api={api} visible viewFactory={factory} />);
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    expect(fetch).toHaveBeenCalledWith('/api/terminals', expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ 'X-Ralph-Token': 't0k' }) }));
    expect(FakeEventSource.last().url).toBe('/api/terminals/t1/stream?token=t0k');

    act(() => FakeEventSource.last().onmessage?.({ data: JSON.stringify({ type: 'data', seq: 0, data: 'PS C:\\repo> ' }) }));
    expect(views[0]!.written).toContain('PS C:\\repo> ');
    views[0]!.type('ls\r');
    await vi.waitFor(() =>
      expect(fetch).toHaveBeenCalledWith('/api/terminals/t1/input', expect.objectContaining({ body: '{"data":"ls\\r"}', headers: expect.objectContaining({ 'X-Ralph-Token': 't0k' }) })),
    );
    act(() => FakeEventSource.last().onmessage?.({ data: JSON.stringify({ type: 'exit', code: 0 }) }));
    expect(views[0]!.written.at(-1)).toContain('[process exited with code 0]');
    expect(screen.getByRole('tab', { name: /Terminal 1 \(exited\)/ })).toBeTruthy();
  });

  it('Unavailable message instead of a terminal', async () => {
    const { api } = makeApi({
      'GET /api/session': { token: 't0k' },
      'GET /api/terminals': [],
      'POST /api/terminals': () => errorResponse(503, { error: 'Terminal unavailable: run npm install @lydell/node-pty' }),
    });
    const { factory, views } = fakeViews();
    render(<TerminalScreen api={api} visible viewFactory={factory} />);
    expect(await screen.findByText('Terminal unavailable: run npm install @lydell/node-pty')).toBeTruthy();
    expect(views).toHaveLength(0);
  });

  it('reattaches to existing sessions instead of creating one; New terminal disabled at 4', async () => {
    const four = ['a', 'b', 'c', 'd'].map((id) => ({ id, cwd: 'C:\\repo' }));
    const routes: Record<string, unknown> = { 'GET /api/session': { token: 't0k' }, 'GET /api/terminals': four };
    for (const t of four) routes[`POST /api/terminals/${t.id}/resize`] = { ok: true };
    const { api, fetch } = makeApi(routes);
    const { factory } = fakeViews();
    render(<TerminalScreen api={api} visible viewFactory={factory} />);
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(4));
    expect(fetch).not.toHaveBeenCalledWith('/api/terminals', expect.objectContaining({ method: 'POST' }));
    expect((screen.getByRole('button', { name: 'New terminal' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('tab', { name: 'Terminal 2' }));
    expect(screen.getByRole('tab', { name: 'Terminal 2' }).getAttribute('aria-selected')).toBe('true');
  });
});
