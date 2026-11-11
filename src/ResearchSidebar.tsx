import { useEffect, useRef, useState, type KeyboardEventHandler, type ReactNode } from "react";
import { PaneResizeHandle } from "./PaneResizeHandle";

const storageKey = "notesdive:research-width";
const minimumWidth = 260;

export function ResearchSidebar({ children, hidden, onKeyDown }: {
  children: ReactNode;
  hidden: boolean;
  onKeyDown: KeyboardEventHandler<HTMLDivElement>;
}) {
  const sidebar = useRef<HTMLDivElement>(null);
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const [preferred, setPreferred] = useState<number | null>(() => {
    try {
      const saved = Number(localStorage.getItem(storageKey));
      return Number.isFinite(saved) && saved >= minimumWidth ? saved : null;
    } catch { return null; }
  });

  useEffect(() => {
    const shell = sidebar.current?.parentElement;
    if (!shell) return;
    const measure = () => setWindowWidth(shell.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(shell);
    measure();
    return () => observer.disconnect();
  }, []);

  // Leave room for the workspace and the navigation, project, and Research tabs.
  const maximum = Math.max(minimumWidth, Math.min(720, windowWidth - 480));
  const defaultWidth = Math.min(440, Math.round(windowWidth * 0.38));
  const width = Math.max(minimumWidth, Math.min(maximum, preferred ?? defaultWidth));
  const resize = (value: number) => {
    const next = Math.round(Math.max(minimumWidth, Math.min(maximum, value)));
    setPreferred(next);
    try { localStorage.setItem(storageKey, String(next)); } catch { /* Keep resizing available without storage. */ }
  };

  const reset = () => {
    setPreferred(null);
    try { localStorage.removeItem(storageKey); } catch { /* Keep resizing available without storage. */ }
  };

  return <div ref={sidebar} id="research-sidebar" className="research-sidebar" style={{ width: preferred ?? undefined }} hidden={hidden} onKeyDown={onKeyDown}>
    {!hidden && <PaneResizeHandle className="pane-resizer research-resizer" label="Resize Research pane"
      width={width} minimum={minimumWidth} maximum={maximum} direction={-1} resize={resize} reset={reset} />}
    {children}
  </div>;
}
