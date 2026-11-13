import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { desktop } from "./api";
import { searchResultMarkdown } from "./research";
import { openWebLink } from "./webLinks";

type Answer = { text: string; sources: { title: string; url: string }[] };

export function QuickLookup({ disabled, append }: {
  disabled: boolean; append: (markdown: string) => boolean;
}) {
  const [query, setQuery] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  useEffect(() => {
    if (!desktop) return;
    void invoke<boolean>("quick_lookup_connected").then(setConnected).catch((e) => setError(String(e)));
  }, []);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setStatus("");
    try { await action(); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }

  const markdown = answer
    ? `${answer.text}\n\nSources:\n${answer.sources.map((source) => `- ${searchResultMarkdown({ ...source, excerpt: "" })}`).join("")}`
    : "";
  return <details className="research-step">
    <summary>Quick lookup with OpenAI</summary>
    <p className="research-hint">Get a short web answer with sources. Each lookup uses your OpenAI API balance. Only the question is sent.</p>
    <form onSubmit={(e) => {
      e.preventDefault();
      if (!desktop || !connected || busy || !query.trim()) return;
      void run(async () => {
        setAnswer(null);
        setAnswer(await invoke<Answer>("quick_lookup", { query: query.trim() }));
      });
    }}>
      <label>Lookup question<input value={query} onChange={(e) => setQuery(e.target.value)} maxLength={500} disabled={busy} /></label>
      <div className="research-actions">
        <button className="quiet-button" disabled={!desktop || !connected || busy || !query.trim()}>Look up</button>
      </div>
    </form>
    <details open={!connected || undefined}>
      <summary>OpenAI API settings</summary>
      <p className="research-hint"><a data-web-link href="https://platform.openai.com/api-keys" onClick={(e) => openWebLink(e, setError)}>Get an OpenAI API key</a>. The key is saved in your system keychain. API usage is billed separately from ChatGPT.</p>
      <label>OpenAI API key<input type="password" autoComplete="off" value={apiKey} maxLength={512} disabled={!desktop || busy} onChange={(e) => setApiKey(e.target.value)} /></label>
      <div className="research-actions">
        <button className="quiet-button" disabled={!desktop || busy || !apiKey.trim()} onClick={() => void run(async () => {
          await invoke("quick_lookup_save_key", { apiKey });
          setApiKey("");
          setConnected(true);
        })}>Save OpenAI key</button>
        {connected && <button className="quiet-button" disabled={busy} onClick={() => void run(async () => {
          await invoke("quick_lookup_remove_key");
          setApiKey("");
          setConnected(false);
          setAnswer(null);
        })}>Remove OpenAI key</button>}
      </div>
    </details>
    <div aria-live="polite">
      {busy && <p role="status">Working…</p>}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert" className="research-error">{error}</p>}
    </div>
    {answer && <article className="research-turn research-web-result">
      <p>{answer.text} {answer.sources.map((source, index) => <a key={source.url} data-web-link href={source.url}
        title={source.title} aria-label={source.title} onClick={(e) => openWebLink(e, setError)}>[{index + 1}] </a>)}</p>
      <div className="research-actions">
        <button className="quiet-button" disabled={busy} onClick={() => void run(async () => {
          try { await navigator.clipboard.writeText(markdown); setStatus("Answer copied."); }
          catch { setError("Could not copy automatically. Select and copy the answer instead."); }
        })}>Copy answer</button>
        <button className="quiet-button" disabled={disabled || busy} onClick={() => {
          setError("");
          setStatus("");
          if (append(markdown)) setStatus("Answer added to the current note.");
          else setError("Open an editable Markdown note before adding this answer.");
        }}>Add answer to note</button>
      </div>
    </article>}
  </details>;
}
