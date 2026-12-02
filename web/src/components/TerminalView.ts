/** The terminal renderer, behind an interface so tests (jsdom, no canvas) can use a fake. */
export interface TerminalView {
  write(data: string): void;
  onInput(listener: (data: string) => void): void;
  onResize(listener: (cols: number, rows: number) => void): void;
  size(): { cols: number; rows: number };
  focus(): void;
  dispose(): void;
}

export type TerminalViewFactory = (container: HTMLElement) => Promise<TerminalView>;

/** xterm.js + fit addon, loaded lazily so the main bundle stays small. */
export const xtermViewFactory: TerminalViewFactory = async (container) => {
  const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit'), import('@xterm/xterm/css/xterm.css')]);
  const term = new Terminal({ cursorBlink: true, fontFamily: 'ui-monospace, "Cascadia Code", Menlo, Consolas, monospace', fontSize: 13, scrollback: 5000 });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(container);
  fit.fit();
  const observer = new ResizeObserver(() => {
    if (container.offsetWidth > 0 && container.offsetHeight > 0) fit.fit();
  });
  observer.observe(container);
  return {
    write: (data) => term.write(data),
    onInput: (listener) => {
      term.onData(listener);
    },
    onResize: (listener) => {
      term.onResize(({ cols, rows }) => listener(cols, rows));
    },
    size: () => ({ cols: term.cols, rows: term.rows }),
    focus: () => term.focus(),
    dispose: () => {
      observer.disconnect();
      term.dispose();
    },
  };
};
