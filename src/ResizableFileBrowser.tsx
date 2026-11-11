import { Children, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { PaneResizeHandle } from "./PaneResizeHandle";

const storageKey = "notesdive:project-folder-width";

export function ResizableFileBrowser({ children }: { children: ReactNode }) {
  const container = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(600);
  const [preferred, setPreferred] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(storageKey));
      return Number.isFinite(saved) && saved >= 125 ? saved : 210;
    } catch { return 210; }
  });
  const maximum = Math.max(125, available - 192);
  const width = Math.min(maximum, Math.max(125, preferred));
  const resize = (value: number) => {
    const next = Math.round(Math.min(maximum, Math.max(125, value)));
    setPreferred(next);
    try { localStorage.setItem(storageKey, String(next)); } catch { /* Keep resizing available without storage. */ }
  };
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setAvailable(element.clientWidth));
    setAvailable(element.clientWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const panes = Children.toArray(children);
  return <div ref={container} className="project-file-browser" style={{ "--folder-width": `${width}px` } as CSSProperties}>
    {panes[0]}
    <PaneResizeHandle className="pane-resizer project-tree-resizer" label="Resize project folder pane"
      width={width} minimum={125} maximum={maximum} resize={resize} reset={() => resize(210)} />
    {panes.slice(1)}
  </div>;
}
