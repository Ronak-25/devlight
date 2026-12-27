import { useEffect, useRef } from 'react';
import { terminalInstance } from './terminalActions';

/** Hosts the persistent xterm element of terminal `id` and keeps it sized to its place. */
export function TerminalView({ id, active }: { id: number; active: boolean }) {
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = box.current;
    const inst = terminalInstance(id);
    if (!container || !inst) return;
    container.appendChild(inst.element);
    let frame = 0;
    const fit = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // A hidden panel has no size; fitting then would shrink the PTY to 2×2.
        if (container.clientWidth > 0 && container.clientHeight > 0) inst.fit.fit();
      });
    };
    const observer = new ResizeObserver(fit);
    observer.observe(container);
    fit();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      if (inst.element.parentElement === container) container.removeChild(inst.element);
    };
  }, [id]);

  useEffect(() => {
    if (active) terminalInstance(id)?.term.focus();
  }, [id, active]);

  return <div className="terminal-view" ref={box} />;
}
