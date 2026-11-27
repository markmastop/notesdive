import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, LoaderCircle, Mic, PencilLine, Square, X } from "lucide-react";
import type { Note } from "./api";
import type { TranscriptResult, TranscriptionProgress, TranscriptDestination } from "./transcription";
import { desktop } from "./api";
import { audioData, formatTranscript, transcriptFilename, readTranscriptionPreference, renameSpeaker, hasRepetition, recordingExtension, recordingMimeTypes, transcriptMarkdown } from "./transcription";

type Config = { whisper: string; ffmpeg: string; model: string };
export type TranscriptionStatus = { working: boolean; recording: boolean; phase: string; percent: number | null; savedPath: string | null };
export function TranscriptionPanel({ open, close, noteName, append, destination, clearDestination, onBusy, onSaved, openSaved, saveFolder, docked = false, onStatus }: {
  open: boolean; close: () => void; docked?: boolean; onStatus?: (status: TranscriptionStatus) => void; noteName: string | null; append: (markdown: string) => boolean;
  saveFolder: TranscriptDestination | null;
  destination: TranscriptDestination | null; clearDestination: () => void; onBusy: (busy: boolean) => void; onSaved: () => void; openSaved: (folder: string, path: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [config, setConfig] = useState<Config>({ whisper: "", ffmpeg: "", model: "" });
  const [checking, setChecking] = useState(true);
  const [speakerReady, setSpeakerReady] = useState(false);
  const [timestamps, setTimestamps] = useState(() => readTranscriptionPreference("notesdive:transcription-timestamps", true));
  const [speakers, setSpeakers] = useState(false);
  const [speakerCount, setSpeakerCount] = useState("");
  const [speakerNames, setSpeakerNames] = useState<Record<number, string>>({});
  const [speakerIds, setSpeakerIds] = useState<number[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [progress, setProgress] = useState<TranscriptionProgress>({ phase: "idle", percent: null });
  const [models, setModels] = useState<string[]>([]);
  const [saved, setSaved] = useState<{ path: string; content: string; folder?: string; note?: Note; automatic: boolean } | null>(null);
  const [exportedPath, setExportedPath] = useState("");
  const savedStatus = useRef<HTMLElement>(null);
  const [setup, setSetup] = useState(false);
  const [audio, setAudio] = useState("");
  const [source, setSource] = useState("");
  const [language, setLanguage] = useState("nl");
  const [text, setText] = useState("");
  const [transcriptSource, setTranscriptSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState(false);
  const [recording, setRecording] = useState(false);
  const [requestingMic, setRequestingMic] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState("");
  const progressPolling = useRef(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const alive = useRef(true);
  const micRequest = useRef(0);
  const ready = !!(config.whisper && config.ffmpeg && config.model);
  const locked = busy || recording || requestingMic;
  const phaseLabel: Record<string, string> = { preparing_audio: "Preparing audio", speakers: "Recognizing speakers", transcribing: "Transcribing", formatting: "Formatting transcript", saving: "Saving transcript", complete: "Completed" };
  useEffect(() => { onBusy(locked); }, [locked, onBusy]);
  useEffect(() => { savedStatus.current?.scrollIntoView({ block: "nearest" }); }, [saved?.path]);
  useEffect(() => {
    if (docked) return;
    if (open) dialog.current?.showModal(); else dialog.current?.close();
  }, [open, docked]);
  useEffect(() => {
    onStatus?.({ working, recording, phase: progress.phase, percent: progress.percent, savedPath: saved?.path ?? null });
  }, [working, recording, progress.phase, progress.percent, saved?.path]);
  useEffect(() => {
    if (!open || !desktop) return;
    setChecking(true);
    void Promise.all([invoke<Config>("transcription_config"), invoke<string[]>("transcription_models"), invoke<{ speakers: boolean }>("transcription_capabilities")])
      .then(([value, available, capability]) => {
        setConfig(value); setModels(available); setSpeakerReady(capability.speakers);
        setSpeakers(readTranscriptionPreference("notesdive:transcription-speakers", capability.speakers) && capability.speakers);
        if (!value.whisper || !value.ffmpeg || !value.model) setSetup(true);
      }).catch((e) => setError(String(e))).finally(() => setChecking(false));
  }, [open]);
  useEffect(() => {
    if (!working) return;
    let current = true;
    const poll = () => { void invoke<TranscriptionProgress>("transcription_progress").then((value) => {
      if (current && progressPolling.current && value.phase && value.phase !== "idle" && value.phase !== "complete") setProgress(value);
    }).catch(() => { /* Inference still works when a progress poll fails. */ }); };
    poll(); const timer = window.setInterval(poll, 500);
    return () => { current = false; window.clearInterval(timer); };
  }, [working]);
  useEffect(() => {
    if (!recording && !working) return;
    const started = Date.now(); setElapsed(0);
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [recording, working]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false; micRequest.current++;
      if (recorder.current?.state === "recording") recorder.current.stop();
      stream.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);
  const stop = () => {
    if (recorder.current?.state === "recording") { setBusy(true); recorder.current.stop(); }
    stream.current?.getTracks().forEach((track) => track.stop());
    setRecording(false);
  };
  const dismiss = () => {
    micRequest.current++; setRequestingMic(false);
    stop(); close();
  };
  const choose = async (kind: keyof Config | "audio") => {
    setBusy(true); setError(""); setNotice("");
    try {
      const path = await invoke<string | null>("transcription_choose", { kind });
      if (path && kind === "audio") { setAudio(path); setSource(path); setPreview(""); }
      if (path && kind !== "audio") { setConfig(await invoke<Config>("transcription_config")); setModels(await invoke<string[]>("transcription_models")); }
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  const record = async () => {
    setError(""); setNotice(""); setRequestingMic(true);
    const request = ++micRequest.current;
    let limit = 0;
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") throw new Error("Microphone recording is unavailable in this webview. You can import an existing recording instead.");
      const media = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!alive.current || request !== micRequest.current) { media.getTracks().forEach((track) => track.stop()); return; }
      stream.current = media;
      const mimeType = recordingMimeTypes.find((mime) => MediaRecorder.isTypeSupported(mime));
      const capture = new MediaRecorder(media, mimeType ? { mimeType, audioBitsPerSecond: 64000 } : { audioBitsPerSecond: 64000 });
      recorder.current = capture;
      const chunks: Blob[] = []; let bytes = 0;

      capture.ondataavailable = (event) => {
        if (event.data.size) { chunks.push(event.data); bytes += event.data.size; }
        if (bytes > 95_000_000 && capture.state === "recording") stop();
      };
      capture.onerror = () => { setError("Microphone recording failed. Check microphone access in your system settings."); stop(); };
      capture.onstop = () => {
        window.clearTimeout(limit); media.getTracks().forEach((track) => track.stop());
        if (!alive.current) return;
        setRecording(false); setBusy(true);
        const blob = new Blob(chunks, { type: capture.mimeType });
        void (async () => {
          try {
            const path = await invoke<string>("transcription_recording", { data: await audioData(blob), extension: recordingExtension(capture.mimeType) });
            if (!alive.current) return;
            setAudio(path); setSource(`Microphone ${transcriptFilename("").replace(/^transcribt-/, "").replace(/\.md$/, "")}.${recordingExtension(capture.mimeType)}`);
            setPreview(URL.createObjectURL(blob));
            setNotice("Recording ready. Save the audio if you want to keep it after quitting NotesDive.");
          } catch (e) { if (alive.current) setError(String(e)); }
          finally { if (alive.current) setBusy(false); }
        })();
      };
      capture.start(1000); setRecording(true);
      limit = window.setTimeout(() => stop(), 60 * 60 * 1000);
    } catch (e) {
      window.clearTimeout(limit);
      if (!alive.current || request !== micRequest.current) return;
      stream.current?.getTracks().forEach((track) => track.stop());
      setError(`Could not record: ${String(e)}. Allow microphone access in your system settings.`);
    } finally { if (alive.current && request === micRequest.current) setRequestingMic(false); }
  };
  const saveInFolder = async (target: TranscriptDestination, input: string, content: string) => {
    const note = await invoke<Note>("transcription_create_note", { folder: target.folder, directory: target.directory, filename: transcriptFilename(input), markdown: transcriptMarkdown(input, content) });
    setSaved({ path: `${target.folder}/${note.path}`, content, folder: target.folder, note, automatic: true }); setNotice(""); onSaved();
  };
  const saveChanges = async () => {
    if (!saved?.note || !saved.folder) { await save(); return; }
    setBusy(true); setError("");
    try {
      const note = await invoke<Note>("transcription_update_note", { folder: saved.folder, path: saved.note.path, markdown: transcriptMarkdown(transcriptSource, text), revision: saved.note.revision });
      setSaved({ ...saved, note, content: text }); setNotice(""); onSaved();
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  const selectModel = async (model: string) => {
    setBusy(true); setError("");
    try { setConfig(await invoke<Config>("transcription_select_model", { model })); }
    catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  const transcribe = async () => {
    const count = speakerCount.trim() ? Number(speakerCount) : null;
    if (speakers && count !== null && (!Number.isInteger(count) || count < 1 || count > 20)) { setError("Choose between 1 and 20 speakers, or leave the number empty for automatic detection."); return; }
    progressPolling.current = true;
    setBusy(true); setWorking(true); setError(""); setNotice(""); setProgress({ phase: "preparing_audio", percent: null });
    const input = source;
    const target = destination;
    try {
      const result = await invoke<TranscriptResult>("transcription_start", { audio, language, options: { timestamps, speakers, speakerCount: speakers ? count : null } });
      progressPolling.current = false;
      const content = formatTranscript(result, timestamps, speakers);
      setText(content); setTranscriptSource(input); setSaved(null); setExportedPath(""); setWarnings(result.warnings); setSpeakerNames({});
      setSpeakerIds([...new Set(result.segments.flatMap((segment) => segment.speaker === null ? [] : [segment.speaker]))].sort((a, b) => a - b));
      setNotice("Transcript ready. Review the text before saving.");
      if (target) { setProgress({ phase: "saving", percent: null }); await saveInFolder(target, input, content); }
      setProgress({ phase: "complete", percent: 100 });
    } catch (e) { setError(String(e)); setProgress({ phase: "idle", percent: null }); } finally { progressPolling.current = false; setBusy(false); setWorking(false); }
  };
  const save = async (audioOnly = false) => {
    setBusy(true); setError(""); setNotice("");
    try {
      const path = await invoke<string | null>(audioOnly ? "transcription_save_recording" : "transcription_save", audioOnly ? {} : { markdown: transcriptMarkdown(transcriptSource, text), filename: transcriptFilename(transcriptSource), folder: (destination ?? saveFolder)?.folder ?? null, directory: (destination ?? saveFolder)?.directory ?? "" });
      if (path) {
        if (audioOnly) setNotice(`Recording saved: ${path}`);
        else if (saved?.note) { setExportedPath(path); setNotice(""); }
        else { setSaved({ path, content: text, automatic: false }); setNotice(""); }
      }
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  const body = <>
    {docked ? <p className="transcription-intro">Record or choose an audio/video file. Whisper runs in the background, so you can keep working while it transcribes.</p> : <>
    <header><div><span className="eyebrow">ON YOUR COMPUTER</span><h2 id="transcription-title">Local transcription</h2></div><button className="icon-button" aria-label="Close transcription" onClick={dismiss}><X size={18} /></button></header>
    <p>Record your microphone or choose an audio/video file. Audio and transcripts stay on your computer. No account or API key required.</p></>}
    {!desktop && <p role="status">Local transcription is available in the NotesDive desktop app.</p>}
    <fieldset disabled={!desktop || locked}>
      <button className="quiet-button" aria-expanded={setup} onClick={() => setSetup(!setup)}>Transcription setup{ready ? " · configured" : " · required"}</button>
      {setup && <div className="transcription-setup">
        <p>Install whisper.cpp and FFmpeg once, then select a local GGML model. For Dutch, choose a multilingual model such as ggml-small.bin (not an .en model).</p>
        <p>On macOS with Homebrew: <code>brew install whisper.cpp ffmpeg</code></p>
        <button className="text-button" onClick={() => void invoke("open_web_link", { url: "https://github.com/ggml-org/whisper.cpp#quick-start" }).catch((e) => setError(String(e)))}>Model download and setup instructions ↗</button>
        {([['whisper', 'whisper-cli'], ['ffmpeg', 'FFmpeg'], ['model', 'GGML model']] as const).map(([kind, label]) => <div className="transcription-path" key={kind}><span><strong>{label}</strong><small title={config[kind]}>{config[kind] || "Not selected"}</small></span><button className="quiet-button" onClick={() => void choose(kind)}>Choose {label}</button></div>)}
      </div>}
    </fieldset>
    {destination && <p className="transcription-destination">New transcript in <strong>{destination.label}</strong><br /><small>{destination.folder}{destination.directory ? `/${destination.directory}` : ""}</small><br /><button className="text-button" disabled={locked} onClick={clearDestination}>Save manually instead</button></p>}
    {!destination && saveFolder && <p className="transcription-destination">Default save folder <strong>{saveFolder.label}</strong><br /><small>{saveFolder.folder}{saveFolder.directory ? `/${saveFolder.directory}` : ""}</small></p>}
    {!!config.model && <label className="transcription-model">Whisper model <select aria-label="Whisper model" value={config.model} disabled={locked} onChange={(event) => void selectModel(event.target.value)}>
      {[...new Set([config.model, ...models])].map((model) => <option key={model} value={model}>{model.split(/[\\/]/).pop()}</option>)}
    </select></label>}
    <div className="transcription-actions">
      <button className="quiet-button" disabled={!desktop || locked} onClick={() => void choose("audio")}>Choose recording</button>
      {recording ? <button className="quiet-button recording-stop" onClick={stop}><Square size={14} /> Stop recording</button> : <button className="quiet-button" disabled={!desktop || locked} onClick={() => void record()}><Mic size={15} /> {requestingMic ? "Waiting for microphone…" : "Record microphone"}</button>}
      <label>Language <select aria-label="Transcription language" disabled={locked} value={language} onChange={(e) => setLanguage(e.target.value)}>
        {[["nl", "Dutch"], ["auto", "Detect automatically"], ["en", "English"], ["de", "German"], ["fr", "French"], ["es", "Spanish"], ["it", "Italian"], ["pt", "Portuguese"]].map(([value, label]) => <option value={value} key={value}>{label}</option>)}
      </select></label>
    </div>
    <div className="transcription-options">
      <label><input type="checkbox" checked={timestamps} disabled={locked} onChange={(event) => { setTimestamps(event.target.checked); try { localStorage.setItem("notesdive:transcription-timestamps", String(event.target.checked)); } catch { /* Session preference remains available. */ } }} /> Timestamps</label>
      <label><input type="checkbox" checked={speakers} disabled={locked || checking || !speakerReady} onChange={(event) => { setSpeakers(event.target.checked); try { localStorage.setItem("notesdive:transcription-speakers", String(event.target.checked)); } catch { /* Session preference remains available. */ } }} /> Speaker labels</label>
      {speakers && <label>Speakers <input aria-label="Number of speakers" type="number" min="1" max="20" placeholder="Auto" value={speakerCount} disabled={locked} onChange={(event) => setSpeakerCount(event.target.value)} /></label>}
    </div>
    {speakers && <p>Automatic speaker count is an estimate. Enter the actual number when known for more reliable labels.</p>}
    {!checking && !speakerReady && <p>Speaker labels need the optional local speaker-analysis runtime and models. Transcription and timestamps remain available.</p>}
    {recording && <p role="status" className="recording-status">● Recording · {elapsed}s · microphone only · maximum 60 minutes</p>}
    {!!source && <p className="transcription-source" title={source}>Recording: {source.split(/[\\/]/).pop()}</p>}
    {preview && <div className="transcription-preview"><audio controls src={preview} /><button className="quiet-button" disabled={locked} onClick={() => void save(true)}>Save recording</button></div>}
    <div className="transcription-actions">
      <button className="primary-button" disabled={!desktop || locked || checking || !audio || !ready} onClick={() => void transcribe()}>{destination ? saved ? "Transcribe again into folder" : "Transcribe into folder" : text ? "Replace transcript" : "Transcribe locally"}</button>
      {working && <><span><LoaderCircle className="spin" size={14} /> {elapsed}s elapsed</span><button className="quiet-button" onClick={() => void invoke("transcription_cancel").catch((e) => setError(String(e)))}>Cancel transcription</button></>}
    </div>
    {(working || progress.phase === "complete") && <div className="transcription-progress">
      <p role="status">{phaseLabel[progress.phase] ?? "Preparing audio"}{progress.percent !== null ? ` · ${progress.percent}%` : "…"}</p>
      <progress aria-label="Current transcription step" max={100} value={progress.percent ?? undefined} />
      {working && <small>Percentage applies to the current step. Preparation may take a moment before progress is reported.</small>}
    </div>}
    {saved && <section ref={savedStatus} className={`transcription-saved${text !== saved.content ? " has-changes" : ""}`} role="status" aria-label="Saved transcript">
      {text !== saved.content ? <PencilLine size={18} /> : <Check size={18} />}<div><strong>{text !== saved.content ? "Changes have not been saved yet" : saved.automatic ? "Transcript saved automatically" : "Transcript saved"}</strong>
        <code>{saved.path.split(/[\\/]/).pop()}</code><small>{saved.path}</small>
        {saved.folder && saved.note && <button className="quiet-button" disabled={locked} onClick={() => openSaved(saved.folder!, saved.note!.path)}>Open saved transcript</button>}
        {text !== saved.content && <button className="primary-button" disabled={locked || !text.trim()} onClick={() => void saveChanges()}>Save changes</button>}
        {text === saved.content && <p>The Markdown file already exists. You do not need to create or save another document.</p>}
      </div>
    </section>}
    {exportedPath && <p role="status">Copy exported to: {exportedPath}</p>}
    {error && <p className="transcription-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!!transcriptSource && <div className="transcription-result">
      {!saved && !working && !busy && <p className="transcription-unsaved" role="status">This transcript has not been saved to a Markdown file yet.</p>}
      {hasRepetition(text) && <p className="transcription-error" role="status">Repeated phrases detected. Review this transcript against the recording before using it.</p>}
      {warnings.map((warning) => <p role="status" key={warning}>{warning}</p>)}
      {speakerIds.length > 0 && <fieldset className="transcription-speaker-names" disabled={locked}><legend>Speaker names · optional, for this recording</legend>
        {speakerIds.map((id) => <label key={id}>Speaker {id}<input aria-label={`Name for speaker ${id}`} placeholder={`Speaker ${id}`} maxLength={80} value={speakerNames[id] ?? ""} onChange={(event) => {
          const name = event.target.value; setSpeakerNames((previous) => ({ ...previous, [id]: name })); setText((previous) => renameSpeaker(previous, id, name));
        }} /></label>)}
      </fieldset>}
      <label htmlFor="transcription-text">Transcript · {transcriptSource.split(/[\\/]/).pop()}</label>
      <textarea id="transcription-text" value={text} disabled={busy} onChange={(e) => setText(e.target.value)} />
      <div className="transcription-actions">{saved && text !== saved.content && <button className="primary-button" disabled={locked || !text.trim()} onClick={() => void saveChanges()}>Save changes to file</button>}{destination && !saved && <button className="primary-button" disabled={locked || !text.trim()} onClick={() => { setBusy(true); setError(""); void saveInFolder(destination, transcriptSource, text).catch((e) => setError(String(e))).finally(() => setBusy(false)); }}>Save transcript in selected folder</button>}
        <button className="quiet-button" disabled={locked || !text.trim()} onClick={() => void save()}>{saved ? "Export a Markdown copy…" : "Save as Markdown"}</button>
        <button className="quiet-button" disabled={locked || !text.trim() || !noteName} onClick={() => { if (append(transcriptMarkdown(transcriptSource, text))) setNotice(`Added to ${noteName}.`); else setError("Open an editable Markdown note first."); }}>Add to {noteName || "open note"}</button></div>
    </div>}
    <p className="transcription-footnote">{docked ? "Collapsing this panel keeps recording and transcription running." : "Closing this window stops the microphone. Transcription continues until finished or cancelled."} Recordings and transcripts remain here during this app session; save them to keep them after quitting. Check names and details against the audio.</p>
  </>;
  if (docked) return <section className="transcription-docked" aria-label="Local transcription" hidden={!open}>{body}</section>;
  return <dialog ref={dialog} className="transcription-dialog" aria-labelledby="transcription-title" onCancel={(event) => { event.preventDefault(); dismiss(); }}>{body}</dialog>;
}
