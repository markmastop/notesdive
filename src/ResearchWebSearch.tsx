import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { desktop } from "./api";
import { openWebLink } from "./webLinks";
import { researchSource, searchResultMarkdown, type ResearchSource } from "./research";

export function ResearchWebSearch({ question, disabled, append }: {
  question: string; disabled: boolean; append: (markdown: string) => boolean;
}) {
  const [query, setQuery] = useState("");
  const [key, setKey] = useState("");
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<ResearchSource[] | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const term = query.trim();
  useEffect(() => {
    if (!desktop) return;
    void invoke<boolean>("google_search_connected").then(setConnected).catch((e) => setError(String(e)));
  }, []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError(""); setStatus("");
    try { await action(); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  const open = async (url: string) => {
    try { await invoke("open_web_link", { url }); }
    catch { setError("Could not open this link in your browser."); }
  };

  return <details className="research-step">
    <summary>Web search</summary>
    <p className="research-hint">Search Google here with Serper, or open Google or DuckDuckGo in your browser. Only your search terms are sent.</p>
    <form onSubmit={(e) => {
      e.preventDefault();
      if (!desktop || busy || !connected || !term) return;
      void run(async () => {
        setResults(null);
        const data = await invoke<ResearchSource[]>("google_search", { query: term });
        const unique = new Map<string, ResearchSource>();
        for (const { title, url, excerpt } of data) {
          try {
            const source = researchSource(title, url, excerpt);
            unique.set(source.url, source);
          } catch { /* Ignore invalid links. */ }
        }
        setResults([...unique.values()]);
        setStatus(unique.size ? `${unique.size} results` : "No results found.");
      });
    }}>
      <label>Search terms<input value={query} onChange={(e) => setQuery(e.target.value)} maxLength={500} disabled={busy} /></label>
      <div className="research-actions">
        {question.trim() && <button type="button" className="quiet-button" disabled={busy} onClick={() => setQuery(question.trim().slice(0, 500))}>Use research question</button>}
        <button className="quiet-button" disabled={!desktop || !connected || busy || !term}>Search Google here</button>
        <button type="button" className="quiet-button" disabled={!desktop || !term} onClick={() => void open(`https://www.google.com/search?q=${encodeURIComponent(term)}`)}>Google ↗</button>
        <button type="button" className="quiet-button" disabled={!desktop || !term} onClick={() => void open(`https://duckduckgo.com/?q=${encodeURIComponent(term)}`)}>DuckDuckGo ↗</button>
      </div>
    </form>
    <details open={!connected || undefined}>
      <summary>Serper settings</summary>
      <p className="research-hint"><a data-web-link href="https://serper.dev/" onClick={(e) => openWebLink(e, setError)}>Get a Serper API key</a>. Searches here use your Serper credits. The key is stored in your system keychain.</p>
      <label>Serper API key<input type="password" autoComplete="off" maxLength={512} value={key} disabled={!desktop || busy} onChange={(e) => setKey(e.target.value)} /></label>
      <div className="research-actions">
        <button className="quiet-button" disabled={!desktop || busy || !key.trim()} onClick={() => void run(async () => {
          await invoke("google_search_save_key", { apiKey: key }); setKey(""); setConnected(true); setStatus("Serper key saved.");
        })}>Save Serper key</button>
        {connected && <button className="quiet-button" disabled={busy} onClick={() => void run(async () => {
          await invoke("google_search_remove_key"); setKey(""); setConnected(false); setResults(null);
        })}>Remove Serper key</button>}
      </div>
    </details>
    <div aria-live="polite" className="research-request-status">
      {busy && <p role="status">Working…</p>}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert" className="research-error">{error}</p>}
    </div>
    {results?.map((source) => <article className="research-turn research-web-result" key={source.url}>
      <a data-web-link href={source.url} onClick={(e) => openWebLink(e, setError)}>{source.title}</a>
      <small>{new URL(source.url).hostname}</small>
      {source.excerpt && <p>{source.excerpt}</p>}
      <div className="research-actions">
        <button className="quiet-button" onClick={async () => {
          setError(""); setStatus("");
          try { await navigator.clipboard.writeText(searchResultMarkdown(source)); setStatus("Result copied."); }
          catch { setError("Could not copy automatically. Select and copy the result text instead."); }
        }}>Copy result</button>
        <button className="quiet-button" disabled={disabled} onClick={() => {
          setError(""); setStatus("");
          if (append(searchResultMarkdown(source))) setStatus("Result added to the current note.");
          else setError("Open an editable Markdown note before adding this result.");
        }}>Add to note</button>
      </div>
    </article>)}
  </details>;
}
