import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { LoaderCircle, Mic, Square, X } from "lucide-react";
import type { Note } from "./api";
import type { TranscriptDestination } from "./transcription";
import { desktop } from "./api";
import { audioData, hasRepetition, recordingExtension, recordingMimeTypes, transcriptMarkdown } from "./transcription";

type Config = { whisper: string; ffmpeg: string; model: string };
export function TranscriptionPanel({ open, close, noteName, append, destination, clearDestination, onBusy, onSaved }: {
  open: boolean; close: () => void; noteName: string | null; append: (markdown: string) => boolean;
  destination: TranscriptDestination | null; clearDestination: () => void; onBusy: (busy: boolean) => void; onSaved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [config, setConfig] = useState<Config>({ whisper: "", ffmpeg: "", model: "" });
  const [models, setModels] = useState<string[]>([]);
  const [savedInFolder, setSavedInFolder] = useState(false);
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
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const alive = useRef(true);
  const micRequest = useRef(0);
  const ready = !!(config.whisper && config.ffmpeg && config.model);
  const locked = busy || recording || requestingMic;
  useEffect(() => { onBusy(locked); }, [locked, onBusy]);
  useEffect(() => { setSavedInFolder(false); }, [destination]);
  useEffect(() => {
    if (open) dialog.current?.showModal(); else dialog.current?.close();
  }, [open]);
  useEffect(() => {
    if (!open || !desktop) return;
    void invoke<string[]>("transcription_models").then(setModels).catch((e) => setError(String(e)));
    void invoke<Config>("transcription_config").then((value) => { setConfig(value); if (!value.whisper || !value.ffmpeg || !value.model) setSetup(true); }).catch((e) => setError(String(e)));
  }, [open]);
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
            setAudio(path); setSource(`Microphone ${new Date().toISOString().replace(/[:.]/g, "-")}.${recordingExtension(capture.mimeType)}`);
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
    const note = await invoke<Note>("transcription_create_note", { folder: target.folder, directory: target.directory, source: input, markdown: transcriptMarkdown(input, content) });
    setSavedInFolder(true); setNotice(`Created: ${target.folder}/${note.path}`); onSaved();
  };
  const selectModel = async (model: string) => {
    setBusy(true); setError("");
    try { setConfig(await invoke<Config>("transcription_select_model", { model })); }
    catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  const transcribe = async () => {
    setBusy(true); setWorking(true); setError(""); setNotice("");
    const input = source;
    const target = destination;
    try {
      const result = await invoke<string>("transcription_start", { audio, language });
      setText(result); setTranscriptSource(input); setSavedInFolder(false); setNotice("Transcript ready. Review the text before saving.");
      if (target) await saveInFolder(target, input, result);
    } catch (e) { setError(String(e)); } finally { setBusy(false); setWorking(false); }
  };
  const save = async (audioOnly = false) => {
    setBusy(true); setError(""); setNotice("");
    try {
      const path = await invoke<string | null>(audioOnly ? "transcription_save_recording" : "transcription_save", audioOnly ? {} : { markdown: transcriptMarkdown(transcriptSource, text) });
      if (path) setNotice(`Saved: ${path}`);
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  return <dialog ref={dialog} className="transcription-dialog" aria-labelledby="transcription-title" onCancel={(event) => { event.preventDefault(); dismiss(); }}>
    <header><div><span className="eyebrow">ON YOUR COMPUTER</span><h2 id="transcription-title">Local transcription</h2></div><button className="icon-button" aria-label="Close transcription" onClick={dismiss}><X size={18} /></button></header>
    <p>Record your microphone or choose an audio/video file. Audio and transcripts stay on your computer. No account or API key required.</p>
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
    {recording && <p role="status" className="recording-status">● Recording · {elapsed}s · microphone only · maximum 60 minutes</p>}
    {!!source && <p className="transcription-source" title={source}>Recording: {source.split(/[\\/]/).pop()}</p>}
    {preview && <div className="transcription-preview"><audio controls src={preview} /><button className="quiet-button" disabled={locked} onClick={() => void save(true)}>Save recording</button></div>}
    <div className="transcription-actions">
      <button className="primary-button" disabled={!desktop || locked || !audio || !ready} onClick={() => void transcribe()}>{destination ? "Transcribe into folder" : text ? "Replace transcript" : "Transcribe locally"}</button>
      {working && <><span role="status"><LoaderCircle className="spin" size={14} /> Converting and transcribing · {elapsed}s</span><button className="quiet-button" onClick={() => void invoke("transcription_cancel").catch((e) => setError(String(e)))}>Cancel transcription</button></>}
    </div>
    {error && <p className="transcription-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!!transcriptSource && <div className="transcription-result">
      {hasRepetition(text) && <p className="transcription-error" role="status">Repeated phrases detected. Review this transcript against the recording before using it.</p>}
      <label htmlFor="transcription-text">Transcript · {transcriptSource.split(/[\\/]/).pop()}</label>
      <textarea id="transcription-text" value={text} disabled={busy} onChange={(e) => setText(e.target.value)} />
      <div className="transcription-actions">{destination && <button className="primary-button" disabled={locked || !text.trim()} onClick={() => { setBusy(true); setError(""); void saveInFolder(destination, transcriptSource, text).catch((e) => setError(String(e))).finally(() => setBusy(false)); }}>{savedInFolder ? "Save another copy in selected folder" : "Save transcript in selected folder"}</button>}<button className="primary-button" disabled={locked || !text.trim()} onClick={() => void save()}>Save as Markdown</button>
        <button className="quiet-button" disabled={locked || !text.trim() || !noteName} onClick={() => { if (append(transcriptMarkdown(transcriptSource, text))) setNotice(`Added to ${noteName}.`); else setError("Open an editable Markdown note first."); }}>Add to {noteName || "open note"}</button></div>
    </div>}
    <p className="transcription-footnote">Closing this window stops the microphone. Transcription continues until finished or cancelled. Recordings and transcripts remain here during this app session; save them to keep them after quitting. Check names and details against the audio.</p>
  </dialog>;
}
