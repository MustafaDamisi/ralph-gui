import { useEffect, useRef } from 'react';

export function LogPanel({ lines, label = 'Output' }: { lines: string[]; label?: string }) {
  const ref = useRef<HTMLPreElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines]);

  return (
    <pre
      ref={ref}
      className="log"
      aria-label={label}
      role="log"
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {lines.length === 0 ? <span className="muted">No output yet.</span> : lines.join('\n')}
    </pre>
  );
}
