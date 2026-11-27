import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronsRight, Globe, Mic, Sparkles } from "lucide-react";
import { engineValue, gib, useSystemMemory } from "./NavigationMemory";

export type DockTab = "research" | "whisper" | "web";

export function AiDock({ open, tab, setOpen, setTab, research, whisper, web, whisperStatus }: {
  open: boolean;
  tab: DockTab;
  setOpen: (open: boolean) => void;
  setTab: (tab: DockTab) => void;
  research: ReactNode;
  whisper: ReactNode;
  web: ReactNode;
  whisperStatus: { active: boolean; recording: boolean; percent: number | null; done: boolean };
}) {
  const memory = useSystemMemory();
  const [memoryDetails, setMemoryDetails] = useState(false);
  const percent = memory && memory.totalBytes > 0 ? Math.round(100 * memory.usedBytes / memory.totalBytes) : null;
  const whisperLabel = whisperStatus.recording ? "rec" : whisperStatus.active ? whisperStatus.percent !== null ? `${whisperStatus.percent}%` : "…" : whisperStatus.done ? "done" : null;
  const show = (next: DockTab) => { setTab(next); setOpen(true); };
  const researchButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (!open && restoreFocus.current) { restoreFocus.current = false; researchButton.current?.focus(); }
  }, [open]);

  return <aside className={`ai-dock${open ? " open" : ""}`} aria-label="Local AI">
    {!open && <div className="ai-strip">
      <button ref={researchButton} className="ai-strip-button" aria-label="Open Research (⌘J)" title="Research · ⌘J" onClick={() => show("research")}><Sparkles size={17} /></button>
      <button className={`ai-strip-button ai-strip-whisper${whisperStatus.active || whisperStatus.recording ? " busy" : ""}`}
        aria-label={`Open Whisper${whisperLabel ? `, ${whisperLabel}` : ""}`} title="Whisper transcription" onClick={() => show("whisper")}>
        <Mic size={17} />{whisperLabel && <span>{whisperLabel}</span>}
      </button>
      <button className="ai-strip-button" aria-label="Open Web search" title="Search the web" onClick={() => show("web")}><Globe size={17} /></button>
      <span className="ai-strip-spacer" />
      {percent !== null && <button className="ai-strip-memory" title="Mac memory in use. Open for details." aria-label={`Memory in use: ${percent}%`} onClick={() => { setMemoryDetails(true); show(tab); }}>{percent}%</button>}
    </div>}
    <div className="ai-panel" hidden={!open} onKeyDown={(event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.stopPropagation(); restoreFocus.current = true; setOpen(false);
    }}>
      <header className="ai-panel-tabs" role="tablist" aria-label="Local AI">
        <button role="tab" aria-selected={tab === "research"} onClick={() => setTab("research")}><Sparkles size={14} aria-hidden="true" />Research</button>
        <button role="tab" aria-selected={tab === "whisper"} onClick={() => setTab("whisper")}><Mic size={14} aria-hidden="true" />Whisper{whisperLabel && <span className="ai-tab-badge">{whisperLabel}</span>}</button>
        <button role="tab" aria-selected={tab === "web"} onClick={() => setTab("web")}><Globe size={14} aria-hidden="true" />Web</button>
        <span className="ai-strip-spacer" />
        <button className="icon-button" aria-label="Collapse AI panel" title="Collapse" onClick={() => { restoreFocus.current = true; setOpen(false); }}><ChevronsRight size={16} /></button>
      </header>
      {memory && percent !== null && <>
        <button className="ai-memory" aria-expanded={memoryDetails} onClick={() => setMemoryDetails((value) => !value)}
          title={`${gib(memory.usedBytes)} of ${gib(memory.totalBytes)} in use`}>
          <span>Local · RAM</span>
          <meter min={0} max={memory.totalBytes} value={memory.usedBytes} aria-label="Mac memory used" />
          <strong>{percent}%</strong>
        </button>
        {memoryDetails && <dl className="ai-memory-details">
          <div><dt>Available</dt><dd>{gib(memory.totalBytes - memory.usedBytes)}</dd></div>
          <div><dt>Qwen</dt><dd>{engineValue(memory.qwen)}</dd></div>
          <div><dt>Whisper</dt><dd>{engineValue(memory.whisper)}</dd></div>
        </dl>}
      </>}
      <div className="ai-panel-body" hidden={tab !== "research"}>{research}</div>
      <div className="ai-panel-body ai-whisper" hidden={tab !== "whisper"}>{whisper}</div>
      <div className="ai-panel-body ai-web" hidden={tab !== "web"}>{web}</div>
    </div>
  </aside>;
}
