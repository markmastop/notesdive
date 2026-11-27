import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { desktop } from "./api";

type EngineMemory = "idle" | "unavailable" | { bytes: number };
type MemoryUsage = {
  usedBytes: number;
  totalBytes: number;
  qwen: EngineMemory;
  whisper: EngineMemory;
};

const format = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const gibibyte = 1024 ** 3;
const gib = (bytes: number) => `${format.format(bytes / gibibyte)} GiB`;

function engineValue(memory: EngineMemory): string {
  if (memory === "idle") return "Idle";
  if (memory === "unavailable") return "—";
  if (memory.bytes >= gibibyte) return gib(memory.bytes);
  if (memory.bytes === 0) return "0 MiB";
  return `${Math.max(1, Math.round(memory.bytes / 1024 ** 2))} MiB`;
}

export { engineValue, gib };
export type { MemoryUsage };

export function useSystemMemory() {
  const [memory, setMemory] = useState<MemoryUsage | null>(null);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    let timeout: number;
    const refresh = async () => {
      if (!document.hidden) {
        const usage = await invoke<MemoryUsage | null>("system_memory").catch(() => null);
        if (active) setMemory(usage);
      }
      if (active) timeout = window.setTimeout(() => void refresh(), 5_000);
    };
    void refresh();
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, []);
  return memory;
}

export function NavigationMemory() {
  const memory = useSystemMemory();
  if (!memory || memory.totalBytes <= 0) return null;
  const { usedBytes, totalBytes, qwen, whisper } = memory;
  const used = `${format.format(usedBytes / gibibyte)} / ${gib(totalBytes)}`;
  const available = gib(totalBytes - usedBytes);
  const percent = Math.round(100 * usedBytes / totalBytes);

  return <dl className="rail-memory" aria-label="Mac and model memory">
    <div title={`Estimated Mac RAM in use: ${used}`}>
      <dt>Used</dt><dd>{percent}%</dd>
      <meter aria-label="Mac memory used" aria-valuetext={used} min={0} max={totalBytes} value={usedBytes} />
    </div>
    <div title={`Estimated Mac RAM available: ${available}, including reclaimable cache`}>
      <dt><abbr title="Estimated available RAM">Avail.</abbr></dt><dd>{available}</dd>
    </div>
    {([["Qwen", qwen], ["Whisper", whisper]] as const).map(([name, usage]) => (
      <div key={name} title={`${name} · ${usage === "unavailable" ? "Measurement unavailable" : engineValue(usage)}`}>
        <dt>{name}</dt><dd>{engineValue(usage)}</dd>
      </div>
    ))}
  </dl>;
}
