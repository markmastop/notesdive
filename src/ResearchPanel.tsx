import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Settings, X, Plus, Send, Copy, FileText, MessageSquare, Square } from "lucide-react";
import { ResearchWebSearch } from "./ResearchWebSearch";
import { desktop } from "./api";
import { invoke } from "@tauri-apps/api/core";
import { useWebUsage, webSearch } from "./webSearch";
import { renderMarkdown } from "./markdown";
import { openWebLink } from "./webLinks";
import { localAi, type LocalModel, type LocalProgress } from "./localAi";
import { networkMode, setNetworkMode } from "./networkMode";
import { researchApi, researchMarkdown, researchPrompt, researchSource, type ResearchProvider, type ResearchMessage, type ResearchModel, type ResearchSource } from "./research";

const largerQwen = "qwen3.5-9b";

type Turn = { provider: ResearchProvider; question: string; content: string; model: string; truncated: boolean; sources: ResearchSource[]; date: Date };
export function ResearchPanel({ noteId, noteName, noteText, disabled, append, close, draft }: {
  noteId: string | null; noteName: string | null; noteText: string; disabled: boolean;
  append: (markdown: string) => boolean; close: () => void; draft?: { text: string; id: number } | null;
}) {
  const [provider, setProvider] = useState<ResearchProvider>("local");
  const local = provider === "local";
  const [ready, setReady] = useState(false);
  const [localModels, setLocalModels] = useState<LocalModel[]>([]);
  const [progress, setProgress] = useState<LocalProgress | null>(null);
  const [stopping, setStopping] = useState(false);
  const [connected, setConnected] = useState(false);
  const [checking, setChecking] = useState(true);
  const [settings, setSettings] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState<ResearchModel[]>([]);
  const [model, setModel] = useState("");
  const [requestedContext, setRequestedContext] = useState<number | null>(null);
  const contextSizes = local ? localModels.find((entry) => entry.id === model)?.contextSizes ?? [] : [];
  const contextTokens = requestedContext !== null && contextSizes.includes(requestedContext)
    ? requestedContext
    : contextSizes[0];
  const [loadingModels, setLoadingModels] = useState(false);
  const [question, setQuestion] = useState(draft?.text ?? "");
  useEffect(() => { if (draft) setQuestion(draft.text); }, [draft?.id]);
  const [includeNote, setIncludeNote] = useState(true);
  // Optional: fetch current web results through Tavily and give them to the model as numbered sources.
  const [webConnected, setWebConnected] = useState(false);
  const [webFirst, setWebFirstState] = useState(() => { try { return localStorage.getItem("notesdive:research-web") === "true"; } catch { return false; } });
  const setWebFirst = (value: boolean) => { setWebFirstState(value); try { localStorage.setItem("notesdive:research-web", String(value)); } catch { /* Preference only. */ } };
  const webUsage = useWebUsage();
  useEffect(() => {
    if (!desktop) return;
    const check = () => void invoke<boolean>("web_search_connected").then(setWebConnected).catch(() => setWebConnected(false));
    check();
    window.addEventListener("notesdive-web-key", check);
    return () => window.removeEventListener("notesdive-web-key", check);
  }, []);
  useEffect(() => { if (!local) setIncludeNote(false); }, [noteId, local]);
  const [sources, setSources] = useState<ResearchSource[]>([]);
  const [sourceTitle, setSourceTitle] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [sourceExcerpt, setSourceExcerpt] = useState("");
  const [messages, setMessages] = useState<ResearchMessage[]>([]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const documentContext = includeNote && !!noteId;
  const contextKey = local ? documentContext ? noteId! : "general" : "online";
  const currentContext = useRef(contextKey);
  currentContext.current = contextKey;
  const submittedContext = useRef<string | null>(null);
  const previousContext = useRef(contextKey);
  const input = useRef<HTMLTextAreaElement>(null);
  const contextRevision = useRef(0);
  const newConversation = () => { contextRevision.current++; setMessages([]); setTurns([]); setNotice(""); setError(""); };
  useEffect(() => {
    if (local && previousContext.current !== contextKey) {
      newConversation(); setSources([]); setSourceTitle(""); setSourceUrl(""); setSourceExcerpt(""); setProgress(null);
      if (asking) void localAi.cancel().catch(() => {});
    }
    previousContext.current = contextKey;
  }, [contextKey, local]);
  const latestAnswer = useRef<HTMLElement>(null);
  const requestStatus = useRef<HTMLDivElement>(null);
  useEffect(() => { if (busy && local) requestStatus.current?.scrollIntoView({ block: "nearest" }); }, [busy, local]);
  useEffect(() => {
    if (!asking) return;
    setElapsed(0);
    const started = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    requestStatus.current?.scrollIntoView({ block: "nearest" });
    return () => window.clearInterval(timer);
  }, [asking]);
  useEffect(() => {
    if (turns.length) latestAnswer.current?.scrollIntoView({ block: "start" });
  }, [turns.length]);
  useEffect(() => {
    if (error || notice) requestStatus.current?.scrollIntoView({ block: "nearest" });
  }, [error, notice]);
  const active = useRef(true);
  // Keep the conversation across navigation; ignore completions after the app unmounts.
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const modelRequest = useRef(0);
  const refreshModels = async (preferred?: string) => {
    const request = ++modelRequest.current;
    setLoadingModels(true);
    try {
      const downloaded = local ? await localAi.models() : [];
      const available = local ? downloaded.filter((m) => m.installed && m.runtime) : await researchApi.models();
      if (!active.current || request !== modelRequest.current) return;
      setLocalModels(downloaded);
      if (local && !available.length) setSettings(true);
      setModels(available);
      setModel((previous) => {
        const selected = preferred ?? previous;
        return available.some((m) => m.id === selected) ? selected : available[0]?.id ?? "";
      });
    } catch (e) { if (active.current && request === modelRequest.current) setError(String(e)); }
    finally { if (active.current && request === modelRequest.current) setLoadingModels(false); }
  };
  useEffect(() => {
    if (!desktop) { setChecking(false); return; }
    void networkMode().then((value) => { if (active.current) { setProvider(value ? "local" : "openrouter"); setReady(true); } })
      .catch((e) => { if (active.current) { setError(String(e)); setChecking(false); } });
  }, []);
  useEffect(() => {
    if (!ready) return;
    let current = true;
    setChecking(true);
    if (local) { setConnected(false); setChecking(false); }
    else void researchApi.connected().then((value) => {
      if (current && active.current) { setConnected(value); setSettings(!value); }
    }).catch((e) => { if (current && active.current) setError(String(e)); })
      .finally(() => { if (current && active.current) setChecking(false); });
    void refreshModels();
    return () => { current = false; modelRequest.current++; };
  }, [provider, ready]);
  useEffect(() => {
    if (!local || !busy) return;
    let current = true;
    const poll = () => { void localAi.progress().then((p) => { if (current && p.phase && (!asking || submittedContext.current === currentContext.current)) setProgress(p); }).catch(() => {}); };
    poll(); const timer = window.setInterval(poll, 300);
    return () => { current = false; clearInterval(timer); };
  }, [local, busy]);
  const changeProvider = async (next: ResearchProvider) => {
    setBusy(true); setError("");
    try {
      await setNetworkMode(next === "local");
      setProvider(next); setModels([]); setModel(""); setLocalModels([]);
      setMessages([]); setTurns([]); setSources([]); setSourceTitle(""); setSourceUrl(""); setSourceExcerpt("");
      setIncludeNote(next === "local"); setApiKey(""); setNotice(""); setProgress(null);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  const manageModel = async (action: "download" | "import" | "remove", id: string) => {
    setBusy(true); setProgress(null); setError(""); setNotice(""); setStopping(false);
    try {
      const result = await localAi[action](id);
      setNotice(result === false ? "Import cancelled." : action === "remove" ? "Local model removed." : "Qwen is ready for offline use.");
      const installed = action !== "remove" && result !== false;
      const selectInstalled = installed && (id !== largerQwen || !model);
      if (selectInstalled) setRequestedContext(null);
      await refreshModels(selectInstalled ? id : undefined);
      if (selectInstalled) setSettings(false);
      else if (installed && id === largerQwen) setNotice("Qwen3.5 9B is ready. Select it under Local model.");
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); setProgress(null); setStopping(false); }
  };
  const stop = async () => {
    setStopping(true);
    try { await localAi.cancel(); } catch (e) { setError(String(e)); setStopping(false); }
  };
  const connection = async (remove = false) => {
    setBusy(true); setError(""); setNotice("");
    try {
      if (remove) await researchApi.disconnect(); else await researchApi.connect(apiKey);
      if (!active.current) return;
      setApiKey(""); setConnected(!remove); setSettings(remove);
      setNotice(remove ? "OpenRouter key removed." : "OpenRouter connected. Key saved in your system keychain.");
    } catch (e) { if (active.current) setError(String(e)); }
    finally { if (active.current) setBusy(false); }
  };
  const canAsk = desktop && ready && !checking && (local || connected) && !!model && !busy && messages.length < 12;
  const ask = async (prompt = question, title = prompt.trim()) => {
    if (!canAsk || !prompt.trim()) return;
    setError(""); setNotice("");
    if (sourceUrl.trim() || sourceTitle.trim() || sourceExcerpt.trim()) {
      setError("Add or clear the source form before asking, so its information is included."); return;
    }
    const submitted = prompt.trim();
    setQuestion(submitted);
    const revision = contextRevision.current;
    const requestContext = contextKey;
    submittedContext.current = requestContext;
    setBusy(true); setAsking(true); setProgress(null); setStopping(false);
    let web: Parameters<typeof researchPrompt>[3];
    if (webFirst && webConnected) {
      try {
        setNotice("Searching the web through Tavily…");
        const found = await webSearch(submitted.slice(0, 400));
        web = { results: found.results.map((result) => ({ title: result.title, url: result.url, excerpt: result.excerpt })), answer: found.answer, date: new Date().toISOString().slice(0, 10) };
        setNotice(found.results.length ? `Found ${found.results.length} web results; asking with them as sources.` : "No web results; asking without them.");
      } catch (e) {
        if (active.current) { setError(`Web search failed, so the question was not sent: ${String(e)}`); setBusy(false); setAsking(false); setNotice(""); }
        return;
      }
    }
    const sentSources = [...new Map([...turns.flatMap((turn) => turn.sources), ...sources, ...(web?.results ?? [])].map((source) => [source.url, { ...source }])).values()];
    const history: ResearchMessage[] = [...messages, { role: "user", content: researchPrompt(submitted, sources, includeNote && noteId ? noteText : undefined, web) }];
    try {
      const result = await researchApi.ask(model, history, provider, contextTokens);
      if (!active.current || (local && (currentContext.current !== requestContext || contextRevision.current !== revision))) return;
      setMessages([...history, { role: "assistant", content: result.content }]);
      setTurns((previous) => [...previous, { question: title, provider, ...result, sources: sentSources, date: new Date() }]);
      setQuestion("");
    } catch (e) { if (active.current && (!local || (currentContext.current === requestContext && contextRevision.current === revision))) setError(String(e)); }
    finally { if (active.current) { setBusy(false); setAsking(false); setProgress(null); setStopping(false); } }
  };
  const sourceEditor = <details><summary>Supply source links and excerpts ({sources.length})</summary>
          <p className="research-hint">Paste text from a source to let the model use it. Links alone are not read. These sources are included with each follow-up.</p>
          {sources.map((source, i) => <div className="research-source" key={`${source.url}:${i}`}><a data-web-link href={source.url} onClick={(e) => openWebLink(e, setError)}>{source.title}</a><button className="icon-button" disabled={busy} aria-label={`Remove source ${source.title}`} onClick={() => setSources(sources.filter((_, index) => index !== i))}><X size={14} /></button></div>)}
          <label>Source title<input value={sourceTitle} disabled={busy} maxLength={300} onChange={(e) => setSourceTitle(e.target.value)} /></label>
          <label>Source URL<input type="url" placeholder="https://…" value={sourceUrl} disabled={busy} maxLength={2000} onChange={(e) => setSourceUrl(e.target.value)} /></label>
          <label>Source excerpt<textarea rows={3} value={sourceExcerpt} disabled={busy} maxLength={12000} onChange={(e) => setSourceExcerpt(e.target.value)} /></label>
          <button className="quiet-button" disabled={busy || !sourceUrl.trim() || sources.length >= 8} onClick={() => {
            try { setSources([...sources, researchSource(sourceTitle, sourceUrl, sourceExcerpt)]); setSourceTitle(""); setSourceUrl(""); setSourceExcerpt(""); setError(""); }
            catch (e) { setError(String(e)); }
          }}>Add source</button>
        </details>;
  const status = <div ref={requestStatus} className="research-request-status" aria-live="polite">
          {asking && (!local || !progress) && <p role="status">{local ? "Working locally" : "Waiting for OpenRouter"} · {elapsed}s{!local && " elapsed"}</p>}
          {!local && asking && elapsed >= 20 && <p className="research-hint">This model is taking longer to respond. A result or error will appear here; you do not need to submit the question again.</p>}
          {local && progress && busy && <div className="local-ai-progress" role="status">
            <p>{({ connecting: "Connecting to model download", downloading: "Downloading Qwen", importing: "Importing Qwen", verifying: "Verifying model", loading: "Loading Qwen", generating: "Generating locally" } as Record<string, string>)[progress.phase] ?? progress.phase}{asking && ` · ${elapsed}s`}
              {progress.total > 0 && ` · ${(progress.received / 1e9).toFixed(2)} / ${(progress.total / 1e9).toFixed(2)} GB`}</p>
            {progress.total > 0 && <progress aria-label="Model download progress" value={progress.received} max={progress.total} />}
            {progress.content && <div className="markdown-preview research-answer" dangerouslySetInnerHTML={{ __html: renderMarkdown(progress.content) }} />}
          </div>}
          {error && <p className="research-error" role="alert">{error}</p>}
          {notice && <p className="research-notice" role="status">{notice}</p>}
        </div>;
  const quickActions = [
    ["Summarize", "Summarize this document concisely in the document's language."],
    ["Action items", "Extract concrete action items from this document in the document's language. Do not invent owners or deadlines."],
    ["Rewrite", "Rewrite this document more clearly and concisely in the document's language, preserving its meaning."],
  ];
  return <aside className="research-panel" aria-label="Research assistant">
    <header className="research-heading"><div><strong>Assistant</strong><small>{local ? `${models.find((m) => m.id === model)?.name.split(" · ")[0] ?? "Qwen"} · local` : "OpenRouter · online"}</small></div>
      <button className="icon-button" aria-label="New conversation" title="New conversation" disabled={busy || (!messages.length && !turns.length)} onClick={newConversation}><Plus size={16} /></button>
      <button className={`icon-button${settings ? " active" : ""}`} aria-label={local ? "Local AI settings" : "OpenRouter settings"} aria-expanded={settings} title="AI settings" onClick={() => setSettings(!settings)}><Settings size={16} /></button>
      <button className="icon-button" aria-label="Close research" onClick={close}><X size={16} /></button>
    </header>
    {settings ? <div className="research-scroll research-preferences">
      <div className="research-settings-title"><strong>AI settings</strong><button className="quiet-button" onClick={() => setSettings(false)}>Done</button></div>
      <label>AI provider<select aria-label="AI provider" value={provider} disabled={busy || !desktop || !ready} onChange={(e) => void changeProvider(e.target.value as ResearchProvider)}>
        <option value="local">On this computer · Qwen</option><option value="openrouter">Online · OpenRouter</option>
      </select></label>
      <small>{local ? "Questions stay on this computer. Model downloads use the internet when you choose Download." : "Online mode enables cloud services. Note context is sent only when selected."} Switching provider clears this conversation.</small>
            {local && <section className="research-settings" aria-label="Local Qwen models">
        <h3>Qwen models</h3><p>Download once, then use offline. No account, API key or separate app required. You can also import the matching Q4_K_M GGUF file.</p>
        {localModels.map((m) => <div className="local-model" key={m.id}>
          <strong>{m.name}</strong><small>{(m.bytes / 1e9).toFixed(1)} GB · {m.memory}</small>
          {!m.runtime && <small role="alert">Bundled AI requires a complete NotesDive build for macOS Apple Silicon.</small>}
          <div className="research-actions">
            {m.installed ? <><span>Installed</span><button className="quiet-button" disabled={busy} onClick={() => void manageModel("remove", m.id)}>Remove {m.name.split(" · ")[0]}</button></> : <>
              <button className="quiet-button" disabled={busy || !m.runtime} onClick={() => void manageModel("download", m.id)}>Download {m.name.split(" · ")[0]}</button>
              <button className="quiet-button" disabled={busy || !m.runtime} onClick={() => void manageModel("import", m.id)}>Import {m.name.split(" · ")[0]}</button></>}
          </div>
        </div>)}
      </section>}
      {!local && <section className="research-settings" aria-label="OpenRouter connection">
        <label>OpenRouter API key<input aria-label="OpenRouter API key" type="password" autoComplete="off" value={apiKey} disabled={busy || !desktop} onChange={(e) => setApiKey(e.target.value)} /></label>
        <div className="research-actions"><button className="quiet-button" disabled={busy || !desktop || !apiKey.trim()} onClick={() => void connection()}>Connect</button>
          {connected && <button className="quiet-button" disabled={busy} onClick={() => void connection(true)}>Disconnect</button>}</div>
        <small>Your key is stored in the system keychain. Free model availability and request limits vary.</small>
      </section>}

      <label>{local ? "Local model" : "Free model"}<select aria-label={local ? "Local research model" : "Free research model"} value={model} disabled={busy || loadingModels || !models.length} onChange={(e) => { setModel(e.target.value); setRequestedContext(null); }}>
        {!models.length && <option value="">{loadingModels ? "Loading models…" : "No model installed"}</option>}
        {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select></label>
      {local && model === largerQwen && <small>On a 16 GB Mac, finish any Whisper transcription before using 9B, especially with 32k context.</small>}
      {contextSizes.length > 1 && <label>Local context
        <select value={contextTokens} disabled={busy || loadingModels} onChange={(event) => setRequestedContext(Number(event.target.value))}>
          {contextSizes.map((size, index) => <option key={size} value={size}>
            {size / 1024}k {index === 0 ? "· Standard" : "· Long notes"}
          </option>)}
        </select>
        <small>A larger window can take longer and use more memory.</small>
      </label>}
      <button className="quiet-button" disabled={busy || loadingModels || !desktop} onClick={() => { setError(""); void refreshModels(); }}>{local ? "Refresh local models" : "Refresh free models"}</button>
      {local && sourceEditor}
      <details><summary>About this conversation</summary><p className="research-hint">Follow-ups include earlier questions, answers and supplied context. Conversations stay in memory until you clear them or quit NotesDive. In local mode, changing between a document and a general question starts a fresh conversation. Review answers before use.</p></details>
      {status}
      {local && busy && <button className="quiet-button" disabled={stopping} onClick={() => void stop()}>{stopping ? "Stopping…" : "Stop local AI"}</button>}
    </div> : <>
      <div className="research-context">
        {local ? <>
          <div className="research-scope" role="group" aria-label="Question context">
            <button type="button" aria-pressed={documentContext} disabled={busy || !noteId} onClick={() => setIncludeNote(true)}><FileText size={13} /> Document</button>
            <button type="button" aria-pressed={!documentContext} disabled={busy} onClick={() => setIncludeNote(false)}><MessageSquare size={13} /> General question</button>
          </div>
          {documentContext && <div className="research-document" title={noteName ?? ""}>{noteName}</div>}
          {documentContext && <div className="research-quick-actions">{quickActions.map(([label, prompt]) => <button type="button" className="quiet-button" key={label} disabled={!canAsk} onClick={() => void ask(prompt, label)}>{label}</button>)}</div>}
        </> : <label className="research-checkbox research-target"><input type="checkbox" checked={documentContext} disabled={busy || !noteId} onChange={(e) => setIncludeNote(e.target.checked)} aria-label="Include this note as context" /><span>{noteName ?? "No document selected"}</span></label>}
      </div>
      <div className="research-scroll research-conversation">
        {!desktop && <p role="status">AI is available in the NotesDive desktop app.</p>}
        {checking && <p role="status">Checking connection…</p>}
        {!turns.length && !busy && <p className="research-empty">{documentContext ? "Choose an action or ask about this document." : "What would you like to work on?"}</p>}
        {turns.map((turn, i) => <article className="research-turn" key={i} ref={i === turns.length - 1 ? latestAnswer : undefined}><h4>{turn.question}</h4>
          {turn.truncated && <p className="research-hint" role="status">Partial answer: generation stopped or reached its output limit. You can keep this text or ask it to continue.</p>}
          <div className="markdown-preview research-answer" onClickCapture={(e) => openWebLink(e, setError)} dangerouslySetInnerHTML={{ __html: renderMarkdown(turn.content) }} />
          <details><summary>{local ? "Edit answer" : "Edit text to insert"}</summary><textarea aria-label={`Edit research answer ${i + 1}`} rows={8} disabled={busy} value={turn.content} onChange={(e) => setTurns((previous) => previous.map((t, index) => index === i ? { ...t, content: e.target.value } : t))} /></details>
          <div className="research-turn-actions"><button className="quiet-button" disabled={busy} aria-label={`Copy answer ${i + 1}`} onClick={() => void navigator.clipboard.writeText(turn.content).then(() => setNotice("Answer copied.")).catch(() => setError("Could not copy this answer."))}><Copy size={13} /> Copy</button>
          <button className="quiet-button" disabled={disabled || busy || !turn.content.trim()} title={noteName ? `Append to ${noteName}` : "Open a Markdown note first"} onClick={() => { if (append(researchMarkdown(turn.content, turn.model, turn.sources, turn.date, turn.truncated, turn.provider))) setNotice(`Added to ${noteName}.`); else setError("Open an editable Markdown note before adding this answer."); }}>{local ? "Add to document" : "Append answer + sources to note"}</button></div>
          {!local && <small>{turn.model} · {turn.sources.length} supplied sources</small>}
        </article>)}
        {status}
      </div>
      <div className="research-composer">
        {!local && <details className="research-online-tools"><summary>Web search and sources</summary><ResearchWebSearch question={question} disabled={disabled} append={append} />{sourceEditor}</details>}
        <textarea ref={input} aria-label="Research question" placeholder={documentContext ? "Ask about this document…" : "Ask a question…"} rows={2} maxLength={16000} value={question} disabled={busy} onChange={(e) => setQuestion(e.target.value)} onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void ask(); }
        }} />
        {webConnected && <label className="research-checkbox research-web-toggle" title="Fetches current results through Tavily first and sends them to the model as numbered sources. Only your question is sent to Tavily.">
          <input type="checkbox" checked={webFirst} disabled={busy} onChange={(e) => setWebFirst(e.target.checked)} />
          <span>Search the web first <small>{webUsage ? `${webUsage.count}/${webUsage.limit} this month` : "Tavily"}</small></span>
        </label>}
        <div className="research-send-row"><small>{local ? webFirst && webConnected ? "On this computer · web via Tavily" : "On this computer" : "Online · OpenRouter"}</small>
          {local && busy ? <button className="quiet-button" disabled={stopping} onClick={() => void stop()}><Square size={13} />{stopping ? "Stopping…" : "Stop local AI"}</button> :
          <button className="quiet-button research-ask" disabled={!canAsk || !question.trim()} title="Enter to send · Shift+Enter for a new line" onClick={() => void ask()}>{busy ? <LoaderCircle size={14} className="spin" /> : <Send size={14} />}{local ? "Send" : busy ? "Working…" : turns.length ? "Ask follow-up" : "Ask OpenRouter"}</button>}
        </div>
      </div>
    </>}
  </aside>;
}
