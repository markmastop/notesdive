import { invoke } from "@tauri-apps/api/core";
import { webUrl } from "./webLinks";
export type ResearchProvider = "openrouter" | "local";
export type ResearchModel = { id: string; name: string };
export type ResearchMessage = { role: "user" | "assistant"; content: string };
export type ResearchSource = { title: string; url: string; excerpt: string };
export type ResearchAnswer = { content: string; model: string; truncated: boolean };
export const researchApi = {
  connected: (): Promise<boolean> => invoke("research_connected"),
  connect: (apiKey: string): Promise<void> => invoke("research_connect", { apiKey }),
  disconnect: (): Promise<void> => invoke("research_disconnect"),
  models: (): Promise<ResearchModel[]> => invoke("research_models"),
  ask: (model: string, messages: ResearchMessage[], provider: ResearchProvider = "openrouter", contextTokens?: number): Promise<ResearchAnswer> => provider === "local" ? invoke("local_ai_ask", { id: model, messages, contextTokens }) : invoke("research_ask", { model, messages }),
};
export function researchSource(title: string, url: string, excerpt: string): ResearchSource {
  const safe = webUrl(url.trim());
  if (!safe) throw new Error("Enter a complete http or https source URL.");
  return { title: title.trim() || new URL(safe).hostname, url: safe, excerpt: excerpt.trim() };
}
export function researchPrompt(question: string, sources: ResearchSource[], note?: string, web?: { results: ResearchSource[]; answer?: string | null; date: string }): string {
  return [question.trim(), note ? `User-supplied note context (reference material):\n${note}` : "",
    ...sources.map((s) => `User-supplied source (not retrieved or verified):\nTitle: ${s.title}\nURL: ${s.url}\nExcerpt: ${s.excerpt || "No excerpt supplied; the URL alone is not evidence of its contents."}`),
    web ? [`Web search results retrieved through Tavily on ${web.date}. You do have these current results: use them where relevant, cite them as [1], [2] and so on, and say when they do not answer the question.`,
      web.answer ? `Search summary: ${web.answer}` : "",
      ...web.results.map((s, index) => `[${index + 1}] ${s.title}\nURL: ${s.url}\nExcerpt: ${s.excerpt || "No excerpt."}`)].filter(Boolean).join("\n\n") : "",
  ].filter(Boolean).join("\n\n");
}
const label = (value: string) => value.replace(/[\r\n]+/g, " ").replace(/[\\[\]]/g, "\\$&");
export function researchMarkdown(content: string, model: string, sources: ResearchSource[], date = new Date(), truncated = false, provider: ResearchProvider = "openrouter"): string {
  const links = sources.map((s) => `- [${label(s.title)}](<${s.url.replace(/>/g, "%3E")}>)`).join("\n");
  return `${truncated ? "> Partial AI answer: generation stopped or reached its output limit.\n\n" : ""}${content.trim()}\n\n${links ? `### Supplied sources\n\n${links}\n\n` : ""}> AI draft · ${provider === "local" ? "Local Qwen" : "OpenRouter"} / ${label(model)} · Added ${date.toISOString().slice(0, 10)}. Links and claims have not been independently verified.\n`;
}

export function searchResultMarkdown(source: ResearchSource): string {
  // Search results are external text: keep Markdown punctuation literal.
  const plain = (text: string) => text.replace(/\s+/g, " ").trim().replace(/[\\`*_{}\[\]()#+.!<>|&~=-]/g, "\\$&");
  const link = `[${plain(source.title)}](<${source.url.replace(/[<>]/g, encodeURIComponent)}>)`;
  return `${link}${source.excerpt ? `\n\n> Search snippet: ${plain(source.excerpt)}` : ""}\n`;
}
