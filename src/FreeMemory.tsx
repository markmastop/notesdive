import { useEffect, useRef, useState } from "react";
import { MemoryStick, X } from "lucide-react";
import { engineValue, useSystemMemory } from "./NavigationMemory";

const gibibyte = 1024 ** 3;
/** Activity Monitor style: binary units labelled GB. */
const gb = (bytes: number) => `${(bytes / gibibyte).toFixed(bytes >= 10 * gibibyte ? 0 : 1)} GB`;

export type MemoryLevel = "ok" | "low" | "critical";
export function memoryLevel(freeBytes: number, totalBytes: number): MemoryLevel {
  if (freeBytes < totalBytes * 0.08) return "critical";
  if (freeBytes < totalBytes * 0.15) return "low";
  return "ok";
}

export function FreeMemory() {
  const memory = useSystemMemory();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    window.addEventListener("pointerdown", dismiss);
    return () => window.removeEventListener("pointerdown", dismiss);
  }, [open]);

  if (!memory || memory.totalBytes <= 0) return null;
  const freeBytes = Math.max(0, memory.totalBytes - memory.usedBytes);
  const level = memoryLevel(freeBytes, memory.totalBytes);
  const free = gb(freeBytes);
  const percentUsed = Math.round(100 * memory.usedBytes / memory.totalBytes);

  return <div ref={root} className="disk-space" onKeyDown={(event) => { if (event.key === "Escape" && open) { event.stopPropagation(); setOpen(false); } }}>
    <button className={`disk-space-button disk-${level}`} aria-expanded={open} aria-haspopup="dialog"
      aria-label={`Free memory: ${free}`} title={`${free} memory available of ${gb(memory.totalBytes)}, including reclaimable cache`}
      onClick={() => setOpen((value) => !value)}>
      <MemoryStick size={14} aria-hidden="true" /><span>{free} RAM</span>
    </button>
    {open && <section className="disk-space-panel" role="dialog" aria-label="Memory">
      <header><strong>Memory</strong><button className="icon-button" aria-label="Close memory" onClick={() => setOpen(false)}><X size={14} /></button></header>
      <div className="disk-space-meter">
        <meter min={0} max={memory.totalBytes} value={memory.usedBytes} aria-label="Memory used" />
        <p>{free} available of {gb(memory.totalBytes)} · {percentUsed}% in use</p>
        {level !== "ok" && <p className={`disk-warning disk-${level}`} role="status">{level === "critical" ? "Memory is almost full. Running Qwen and Whisper together may be slow." : "Memory is getting tight."}</p>}
      </div>
      <h3>Local AI</h3>
      <ul>
        <li><span>Qwen</span><span>{engineValue(memory.qwen)}</span></li>
        <li><span>Whisper</span><span>{engineValue(memory.whisper)}</span></li>
      </ul>
      <p className="disk-hint">Available includes cache macOS can reclaim. Updates every few seconds.</p>
    </section>}
  </div>;
}
