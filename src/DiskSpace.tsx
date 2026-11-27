import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { HardDrive, LoaderCircle, X } from "lucide-react";
import { desktop } from "./api";

type Space = { freeBytes: number; totalBytes: number };
type Usage = { path: string; totalBytes: number; parts: { name: string; bytes: number }[] };

const gigabyte = 1000 ** 3;
const labels: Record<string, string> = {
  "local-ai": "Local AI (Qwen)",
  models: "Whisper models",
  "diarization-models": "Speaker analysis models",
  "diarization-venv": "Speaker analysis runtime",
  "app-backups": "App backups",
};

/** Formats bytes the way Finder does: decimal units. */
export function formatBytes(bytes: number) {
  if (bytes >= 10 * gigabyte) return `${Math.round(bytes / gigabyte)} GB`;
  if (bytes >= gigabyte) return `${(bytes / gigabyte).toFixed(1)} GB`;
  if (bytes >= 1000 ** 2) return `${Math.round(bytes / 1000 ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1000))} kB`;
}

export type DiskLevel = "ok" | "low" | "critical";
export function diskLevel({ freeBytes, totalBytes }: Space): DiskLevel {
  if (freeBytes < 10 * gigabyte) return "critical";
  if (freeBytes < 20 * gigabyte || freeBytes < totalBytes * 0.1) return "low";
  return "ok";
}

export const refreshDiskSpace = () => window.dispatchEvent(new Event("notesdive-disk-refresh"));

export function DiskSpace() {
  const [space, setSpace] = useState<Space | null>(null);
  const [open, setOpen] = useState(false);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [usageError, setUsageError] = useState("");
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    const refresh = () => void invoke<Space>("disk_space").then((value) => { if (alive) setSpace(value); }).catch(() => { /* Keep the last value. */ });
    refresh();
    const timer = window.setInterval(refresh, 5 * 60_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("notesdive-disk-refresh", refresh);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("notesdive-disk-refresh", refresh);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setUsageError("");
    void invoke<Usage>("disk_usage").then((value) => { if (alive) setUsage(value); }).catch((error) => { if (alive) setUsageError(String(error)); });
    const dismiss = (event: Event) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    window.addEventListener("pointerdown", dismiss);
    return () => { alive = false; window.removeEventListener("pointerdown", dismiss); };
  }, [open]);

  if (!space || space.totalBytes <= 0) return null;
  const level = diskLevel(space);
  const free = formatBytes(space.freeBytes);
  const percentFree = Math.round(100 * space.freeBytes / space.totalBytes);

  return <div ref={root} className="disk-space" onKeyDown={(event) => { if (event.key === "Escape" && open) { event.stopPropagation(); setOpen(false); } }}>
    <button className={`disk-space-button disk-${level}`} aria-expanded={open} aria-haspopup="dialog"
      aria-label={`Free disk space: ${free}`} title={`${free} free of ${formatBytes(space.totalBytes)} (${percentFree}%)`}
      onClick={() => setOpen((value) => !value)}>
      <HardDrive size={14} aria-hidden="true" /><span>{free} free</span>
    </button>
    {open && <section className="disk-space-panel" role="dialog" aria-label="Disk space">
      <header><strong>Disk space</strong><button className="icon-button" aria-label="Close disk space" onClick={() => setOpen(false)}><X size={14} /></button></header>
      <div className="disk-space-meter">
        <meter min={0} max={space.totalBytes} value={space.totalBytes - space.freeBytes} aria-label="Disk used" />
        <p>{free} free of {formatBytes(space.totalBytes)} · {percentFree}% free</p>
        {level !== "ok" && <p className={`disk-warning disk-${level}`} role="status">{level === "critical" ? "Your disk is almost full. Transcriptions and model downloads may fail." : "Your disk is getting full."}</p>}
      </div>
      <h3>Used by NotesDive</h3>
      {usageError ? <p className="disk-error" role="alert">{usageError}</p> : !usage ? <p className="disk-loading"><LoaderCircle size={13} className="spin" /> Measuring…</p> : <>
        <ul>
          {usage.parts.map((part) => <li key={part.name}><span>{labels[part.name] ?? part.name}</span><span>{formatBytes(part.bytes)}</span></li>)}
          {!usage.parts.length && <li><span>Nothing stored yet</span><span /></li>}
        </ul>
        <p className="disk-total"><span>Total</span><span>{formatBytes(usage.totalBytes)}</span></p>
        <small title={usage.path}>{usage.path}</small>
      </>}
      <p className="disk-hint">Your notes and folders are not included and are never removed here. Remove models you no longer use in Local AI or transcription setup.</p>
    </section>}
  </div>;
}
