import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { desktop } from "./api";

export type WebResult = { title: string; url: string; excerpt: string };
export type WebUsage = { month: string; count: number; limit: number };
export type WebSearch = { answer: string | null; results: WebResult[]; usage: WebUsage | null };

const usageEvent = "notesdive-web-usage";

/** Searches through Tavily and shares the updated monthly count with every panel that shows it. */
export async function webSearch(query: string): Promise<WebSearch> {
  const result = await invoke<WebSearch>("web_search", { query });
  if (result.usage) window.dispatchEvent(new CustomEvent(usageEvent, { detail: result.usage }));
  return result;
}

export function useWebUsage() {
  const [usage, setUsage] = useState<WebUsage | null>(null);
  useEffect(() => {
    if (!desktop) return;
    void invoke<WebUsage>("web_search_usage").then(setUsage).catch(() => setUsage(null));
    const update = (event: Event) => setUsage((event as CustomEvent<WebUsage>).detail);
    window.addEventListener(usageEvent, update);
    return () => window.removeEventListener(usageEvent, update);
  }, []);
  return usage;
}

export function usageLabel(usage: WebUsage) {
  const [year, month] = usage.month.split("-").map(Number);
  const name = new Date(year, month - 1, 1).toLocaleDateString("en", { month: "long" });
  return `${usage.count.toLocaleString("en")} of ${usage.limit.toLocaleString("en")} free searches used in ${name}`;
}
export const usageLevel = (usage: WebUsage) => usage.count >= usage.limit ? "over" : usage.count >= usage.limit * 0.9 ? "high" : "ok";
