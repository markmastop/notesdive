import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowUpRight, Copy, FilePlus2, Link2, LoaderCircle, Search, Sparkles } from "lucide-react";
import { desktop } from "./api";
import { usageLabel, usageLevel, useWebUsage, webSearch, type WebResult, type WebSearch } from "./webSearch";


const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };
const openUrl = (url: string) => desktop ? invoke("open_web_link", { url }) : Promise.resolve(void window.open(url, "_blank", "noopener,noreferrer"));
const markdownLink = (result: WebResult) => `[${result.title.replace(/([\\[\]])/g, "\\$1")}](<${result.url.replace(/>/g, "%3E")}>)`;

/** Web search through Tavily. Only the typed query leaves the computer. */
export function WebSearchPanel({ request, noteName, append, saveLink, projectName, askQwen }: {
  request: { query: string; id: number } | null;
  noteName: string | null;
  append: (markdown: string) => boolean;
  saveLink: ((title: string, url: string) => Promise<unknown>) | null;
  projectName: string | null;
  askQwen: (question: string) => void;
}) {
  const [connected, setConnected] = useState<boolean | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [query, setQuery] = useState(request?.query ?? "");
  const [searched, setSearched] = useState("");
  const [data, setData] = useState<WebSearch | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [settings, setSettings] = useState(false);
  const usage = useWebUsage();

  useEffect(() => {
    if (!desktop) { setConnected(false); return; }
    void invoke<boolean>("web_search_connected").then(setConnected).catch((reason) => { setConnected(false); setError(String(reason)); });
  }, []);
  const search = async (text = query) => {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true); setError(""); setNotice("");
    try { setData(await webSearch(value)); setSearched(value); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    if (!request) return;
    setQuery(request.query);
    if (connected && request.query.trim()) void search(request.query);
  }, [request?.id, connected]);

  const act = async (action: () => Promise<unknown> | unknown, done: string) => {
    setError(""); setNotice("");
    try { await action(); setNotice(done); } catch (reason) { setError(String(reason)); }
  };
  const saveKey = async () => {
    setBusy(true); setError("");
    try { await invoke("web_search_save_key", { apiKey }); setApiKey(""); setConnected(true); setSettings(false); window.dispatchEvent(new Event("notesdive-web-key")); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  };
  const removeKey = async () => {
    setBusy(true); setError("");
    try { await invoke("web_search_remove_key"); setConnected(false); setData(null); window.dispatchEvent(new Event("notesdive-web-key")); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  };
  const summaryQuestion = () => data ? `Summarize what these web results say about “${searched}”. Cite the sources by number.\n\n${
    data.results.map((result, index) => `[${index + 1}] ${result.title} — ${result.url}\n${result.excerpt}`).join("\n\n")}` : "";

  if (connected === null) return <section className="web-search" aria-label="Web search"><p className="web-muted"><LoaderCircle size={13} className="spin" /> Checking…</p></section>;
  if (!connected || settings) return <section className="web-search" aria-label="Web search">
    <h3>Search the web with Tavily</h3>
    <p className="web-muted">Tavily returns web results and a short answer. Only the words you search for are sent to Tavily; your notes and documents are never included. The key is stored in your macOS keychain.</p>
    <button className="text-button" onClick={() => void openUrl("https://app.tavily.com").catch((reason) => setError(String(reason)))}>Get a free API key at tavily.com <ArrowUpRight size={12} /></button>
    <form onSubmit={(event) => { event.preventDefault(); void saveKey(); }}>
      <label htmlFor="tavily-key">Tavily API key</label>
      <input id="tavily-key" type="password" autoComplete="off" placeholder="tvly-…" value={apiKey} onChange={(event) => setApiKey(event.target.value)} disabled={busy || !desktop} />
      <div className="web-actions">
        <button className="primary-button" disabled={busy || !apiKey.trim() || !desktop}>Save key</button>
        {connected && <button type="button" className="quiet-button" onClick={() => setSettings(false)}>Cancel</button>}
        {connected && <button type="button" className="quiet-button web-remove" disabled={busy} onClick={() => void removeKey()}>Remove key</button>}
      </div>
    </form>
    {!desktop && <p className="web-muted">Web search is available in the NotesDive desktop app.</p>}
    {error && <p className="web-error" role="alert">{error}</p>}
  </section>;

  return <section className="web-search" aria-label="Web search">
    <form className="web-query" role="search" onSubmit={(event) => { event.preventDefault(); void search(); }}>
      <Search size={14} aria-hidden="true" />
      <input type="search" aria-label="Search the web" placeholder="Search the web…" value={query} onChange={(event) => setQuery(event.target.value)} disabled={busy} />
      <button className="primary-button" disabled={busy || !query.trim()}>{busy ? <LoaderCircle size={13} className="spin" /> : "Search"}</button>
    </form>
    <p className="web-muted web-privacy">Only your search words go to Tavily. <button className="text-button" onClick={() => setSettings(true)}>Key settings</button></p>
    {usage && <div className={`web-usage usage-${usageLevel(usage)}`} title="Counted on this computer. Your Tavily dashboard shows the exact balance.">
      <meter min={0} max={usage.limit} value={Math.min(usage.count, usage.limit)} aria-label="Free Tavily searches used this month" />
      <span>{usageLabel(usage)}</span>
      {usageLevel(usage) === "over" && <span className="web-error">The free credits for this month are used up; Tavily may refuse or charge further searches.</span>}
    </div>}
    {error && <p className="web-error" role="alert">{error}</p>}
    {notice && <p className="web-notice" role="status">{notice}</p>}
    {data && <>
      {data.answer && <div className="web-answer"><strong>Answer</strong><p>{data.answer}</p></div>}
      <ol className="web-results" aria-label="Web results">
        {data.results.map((result, index) => <li key={result.url}>
          <button className="web-result-title" onClick={() => void openUrl(result.url).catch((reason) => setError(String(reason)))} title={result.url}>
            <span className="web-result-number">{index + 1}</span>{result.title}<ArrowUpRight size={12} aria-hidden="true" />
          </button>
          <small>{host(result.url)}</small>
          {result.excerpt && <p>{result.excerpt}</p>}
          <div className="web-result-actions">
            <button disabled={!noteName} title={noteName ? `Add a link to ${noteName}` : "Open an editable note first"} aria-label={`Add ${result.title} to the open note`}
              onClick={() => void act(() => { if (!append(`- ${markdownLink(result)}`)) throw new Error("Open an editable Markdown note first."); }, `Added to ${noteName}.`)}><FilePlus2 size={13} /> Note</button>
            {saveLink && <button title={`Save to the links of ${projectName}`} aria-label={`Save ${result.title} to project links`}
              onClick={() => void act(() => saveLink(result.title, result.url), `Saved to ${projectName} links.`)}><Link2 size={13} /> Project</button>}
            <button aria-label={`Copy link to ${result.title}`} onClick={() => void act(() => navigator.clipboard.writeText(result.url), "Link copied.")}><Copy size={13} /></button>
          </div>
        </li>)}
      </ol>
      {!data.results.length && <p className="web-muted">No results for “{searched}”.</p>}
      {data.results.length > 0 && <button className="quiet-button web-ask" onClick={() => askQwen(summaryQuestion())}><Sparkles size={14} /> Ask Qwen about these results</button>}
    </>}
    {!data && !busy && <p className="web-muted">Search for a topic, then open results, add them to your note or save them as project links.</p>}
  </section>;
}
