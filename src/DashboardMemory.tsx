import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { desktop } from "./api";

type MemoryUsage = { usedBytes: number; totalBytes: number };

const format = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const gibibytes = 1024 ** 3;

export function DashboardMemory() {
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

  if (!memory || memory.totalBytes <= 0) return null;
  const { usedBytes, totalBytes } = memory;
  const value = `${format.format(usedBytes / gibibytes)} / ${format.format(totalBytes / gibibytes)} GiB`;

  return <div className="dashboard-memory" title="Estimated system-wide RAM use">
    <span>Memory <strong>{value}</strong></span>
    <meter aria-label="Mac memory used" aria-valuetext={value} min={0} max={totalBytes} value={usedBytes} />
  </div>;
}
