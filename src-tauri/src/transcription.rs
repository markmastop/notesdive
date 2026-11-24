//! Optional, offline transcription using user-installed whisper.cpp and FFmpeg.
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::{Path, PathBuf}, process::{Child, Command, Stdio}, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
use crate::transcription_segments::{Options, Transcript, Turn};

type Result<T> = std::result::Result<T, String>;
#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Config { whisper: String, ffmpeg: String, model: String }
#[derive(Default)]
pub struct TranscriptionState { job: Mutex<Option<Arc<Job>>>, recording: Mutex<Option<tempfile::NamedTempFile>> }
#[derive(Default)]
struct Job { cancel: AtomicBool, child: Mutex<Option<Child>>, progress: Mutex<Progress> }
#[derive(Clone, Default, Serialize)]
pub struct Progress { phase: String, percent: Option<u8> }
#[derive(Clone)]
struct SpeakerRuntime { python: PathBuf, segmentation: PathBuf, embedding: PathBuf }
impl SpeakerRuntime {
    fn in_folder(root: &Path) -> Option<Self> {
        let runtime = Self {
            python: root.join(if cfg!(windows) { "diarization-venv/Scripts/python.exe" } else { "diarization-venv/bin/python" }),
            segmentation: root.join("diarization-models/segmentation.onnx"),
            embedding: root.join("diarization-models/embedding.onnx"),
        };
        [runtime.python.as_path(), runtime.segmentation.as_path(), runtime.embedding.as_path()].iter().all(|path| path.is_file()).then_some(runtime)
    }
}
#[derive(Serialize)]
pub struct Capabilities { speakers: bool }
#[tauri::command]
pub fn transcription_capabilities(app: tauri::AppHandle) -> Result<Capabilities> {
    let path = config_path(&app)?;
    Ok(Capabilities { speakers: SpeakerRuntime::in_folder(path.parent().ok_or("Invalid settings folder")?).is_some() })
}
#[tauri::command]
pub fn transcription_progress(state: tauri::State<'_, TranscriptionState>) -> Result<Progress> {
    let slot = state.job.lock().map_err(|e| e.to_string())?;
    match slot.as_ref() {
        Some(job) => Ok(job.progress.lock().map_err(|e| e.to_string())?.clone()),
        None => Ok(Progress { phase: "idle".into(), percent: None }),
    }
}
fn progress_number(line: &str) -> Option<u8> {
    let value = if let Some(value) = line.strip_prefix("NOTESDIVE_PROGRESS=") { value.trim() }
        else if line.contains("whisper_print_progress_callback") { line.split("progress =").nth(1)?.split('%').next()?.trim() }
        else { return None; };
    value.parse::<u8>().ok().filter(|&value| value <= 100)
}
fn read_progress(reader: &mut fs::File, pending: &mut Vec<u8>, job: &Job) {
    use std::io::Read;
    if reader.read_to_end(pending).is_err() { return; }
    if let Some(end) = pending.iter().rposition(|&byte| byte == b'\n') {
        for line in String::from_utf8_lossy(&pending[..end]).lines() {
            if let Some(value) = progress_number(line) {
                if let Ok(mut progress) = job.progress.lock() { progress.percent = Some(progress.percent.unwrap_or(0).max(value.min(99))); }
            }
        }
        pending.drain(..=end);
    }
    if pending.len() > 16384 { pending.clear(); }
}
impl Job {
    fn phase(&self, phase: &str, percent: Option<u8>) {
        if let Ok(mut value) = self.progress.lock() { *value = Progress { phase: phase.into(), percent }; }
    }
    fn stop(&self) {
        self.cancel.store(true, Ordering::Relaxed);
        if let Ok(mut child) = self.child.lock() {
            if let Some(child) = child.as_mut() { let _ = child.kill(); let _ = child.wait(); }
        }
    }
}
impl TranscriptionState {
    #[cfg(target_os = "macos")]
    pub(crate) fn memory_usage(&self) -> crate::system_memory::EngineMemory {
        use crate::system_memory::{engine_memory, EngineMemory};
        let Ok(job) = self.job.lock() else { return EngineMemory::Unavailable };
        let Some(job) = job.as_ref() else { return EngineMemory::Idle };
        let Ok(progress) = job.progress.lock() else { return EngineMemory::Unavailable };
        if progress.phase != "transcribing" { return EngineMemory::Idle }
        drop(progress);
        let Ok(child) = job.child.lock() else { return EngineMemory::Unavailable };
        engine_memory(child.as_ref())
    }
    pub fn shutdown(&self) {
        if let Ok(job) = self.job.lock() { if let Some(job) = job.as_ref() { job.stop(); } }
        if let Ok(mut recording) = self.recording.lock() { recording.take(); }
    }
}

fn config_path(app: &tauri::AppHandle) -> Result<PathBuf> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("transcription.json"))
}
fn detect(name: &str) -> String {
    let filename = if cfg!(windows) { format!("{name}.exe") } else { name.into() };
    let mut dirs = vec![PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/usr/local/bin"), PathBuf::from("/usr/bin")];
    if let Some(path) = std::env::var_os("PATH") { dirs.extend(std::env::split_paths(&path)); }
    dirs.into_iter().map(|dir| dir.join(&filename)).find(|path| path.is_file())
        .map(|path| path.to_string_lossy().into_owned()).unwrap_or_default()
}
#[tauri::command]
pub fn transcription_config(app: tauri::AppHandle) -> Result<Config> {
    let path = config_path(&app)?;
    let mut config: Config = if path.exists() { serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())? } else { Config::default() };
    if config.whisper.is_empty() { config.whisper = detect("whisper-cli"); }
    if config.ffmpeg.is_empty() { config.ffmpeg = detect("ffmpeg"); }
    Ok(config)
}
#[tauri::command]
pub async fn transcription_choose(app: tauri::AppHandle, kind: String) -> Result<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app.dialog().file();
        dialog = match kind.as_str() {
            "audio" => dialog.set_title("Choose an audio or video recording").add_filter("Recordings", &["wav", "mp3", "m4a", "mp4", "ogg", "flac", "webm", "aac", "mov", "qt", "qta", "aiff", "opus"]),
            "model" => dialog.set_title("Choose a whisper.cpp GGML model").add_filter("GGML model", &["bin"]),
            "whisper" => dialog.set_title("Choose the whisper-cli executable"),
            "ffmpeg" => dialog.set_title("Choose the ffmpeg executable"),
            _ => return Err("Unknown transcription file type.".into()),
        };
        let Some(file) = dialog.blocking_pick_file() else { return Ok(None); };
        let path = file.into_path().map_err(|e| e.to_string())?.canonicalize().map_err(|e| e.to_string())?;
        if !path.is_file() { return Err("Choose a file.".into()); }
        if kind != "audio" {
            let mut config = transcription_config(app.clone())?;
            let value = path.to_string_lossy().into_owned();
            match kind.as_str() { "model" => config.model = value, "whisper" => config.whisper = value, _ => config.ffmpeg = value }
            let destination = config_path(&app)?;
            let mut temp = tempfile::NamedTempFile::new_in(destination.parent().ok_or("Invalid settings folder")?).map_err(|e| e.to_string())?;
            serde_json::to_writer(&mut temp, &config).map_err(|e| e.to_string())?;
            temp.as_file().sync_all().map_err(|e| e.to_string())?;
            temp.persist(destination).map_err(|e| e.to_string())?;
        }
        Ok(Some(path.to_string_lossy().into_owned()))
    }).await.map_err(|e| e.to_string())?
}

// Keep microphone recordings in an owned temporary file, removed when replaced or on exit.
#[tauri::command]
pub fn transcription_recording(state: tauri::State<'_, TranscriptionState>, data: String, extension: String) -> Result<String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    if !["webm", "mp4", "ogg"].contains(&extension.as_str()) { return Err("Unsupported recording format.".into()); }
    if data.len() > 133_333_336 { return Err("Recording is too large (maximum 100 MB).".into()); }
    let job = state.job.lock().map_err(|e| e.to_string())?;
    if job.is_some() { return Err("Wait for transcription to finish before replacing the recording.".into()); }
    let bytes = STANDARD.decode(data).map_err(|e| e.to_string())?;
    if bytes.is_empty() { return Err("The microphone recording is empty.".into()); }
    let mut file = tempfile::Builder::new().prefix("notesdive-recording-").suffix(&format!(".{extension}")).tempfile().map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| e.to_string())?;
    let path = file.path().to_string_lossy().into_owned();
    *state.recording.lock().map_err(|e| e.to_string())? = Some(file);
    Ok(path)
}
#[tauri::command]
pub async fn transcription_save_recording(app: tauri::AppHandle, state: tauri::State<'_, TranscriptionState>) -> Result<Option<String>> {
    let (source, extension) = {
        let slot = state.recording.lock().map_err(|e| e.to_string())?;
        let recording = slot.as_ref().ok_or("No microphone recording available.")?;
        (recording.reopen().map_err(|e| e.to_string())?, recording.path().extension().and_then(|ext| ext.to_str()).ok_or("Missing recording format")?.to_owned())
    };
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app.dialog().file().set_title("Save microphone recording").set_file_name(format!("recording.{extension}")).add_filter("Audio recording", &[extension.as_str()]).blocking_save_file() else { return Ok(None); };
        let path = save_destination(file.into_path().map_err(|e| e.to_string())?, &extension)?;
        let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid destination")?).map_err(|e| e.to_string())?;
        std::io::copy(&mut &source, &mut temp).map_err(|e| e.to_string())?;
        temp.as_file().sync_all().map_err(|e| e.to_string())?;
        temp.persist(&path).map_err(|e| e.to_string())?;
        Ok(Some(path.to_string_lossy().into_owned()))
    }).await.map_err(|e| e.to_string())?
}

// Poll the child so cancellation kills and reaps it before temporary files are removed.
fn run(command: &mut Command, job: &Job, label: &str, dir: &Path) -> Result<()> {
    let log_path = dir.join("process.log");
    let log = fs::File::create(&log_path).map_err(|e| e.to_string())?;
    {
        let mut slot = job.child.lock().map_err(|e| e.to_string())?;
        if job.cancel.load(Ordering::Relaxed) { return Err("Transcription cancelled.".into()); }
        *slot = Some(command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(log).spawn()
            .map_err(|e| format!("Could not start {label}: {e}. Check your transcription setup."))?);
    }
    let mut progress_reader = fs::File::open(&log_path).map_err(|e| e.to_string())?;
    let mut pending = Vec::new();
    let started = Instant::now();
    let status = loop {
        read_progress(&mut progress_reader, &mut pending, job);
        {
            let mut slot = job.child.lock().map_err(|e| e.to_string())?;
            let child = slot.as_mut().ok_or("Transcription process disappeared.")?;
            if job.cancel.load(Ordering::Relaxed) || started.elapsed() > Duration::from_secs(6 * 60 * 60) {
                let _ = child.kill(); let _ = child.wait(); slot.take();
                return Err(if job.cancel.load(Ordering::Relaxed) { "Transcription cancelled." } else { "Transcription exceeded the six-hour time limit." }.into());
            }
            match child.try_wait() {
                Ok(Some(status)) => { slot.take(); break status; }
                Ok(None) => {},
                Err(e) => { let _ = child.kill(); let _ = child.wait(); slot.take(); return Err(e.to_string()); }
            }
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    read_progress(&mut progress_reader, &mut pending, job);
    if !status.success() {
        use std::io::{Read, Seek, SeekFrom};
        let mut log = fs::File::open(log_path).map_err(|e| e.to_string())?;
        let len = log.metadata().map_err(|e| e.to_string())?.len();
        log.seek(SeekFrom::Start(len.saturating_sub(3000))).map_err(|e| e.to_string())?;
        let mut bytes = Vec::new(); log.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        return Err(format!("{label} failed: {}", String::from_utf8_lossy(&bytes).trim()));
    }
    Ok(())
}
#[cfg(test)]
fn transcribe(config: &Config, audio: &Path, language: &str, job: &Job) -> Result<String> {
    transcribe_detailed(config, audio, language, &Options::default(), None, job).map(|result| result.text)
}
fn transcribe_detailed(config: &Config, audio: &Path, language: &str, options: &Options, runtime: Option<&SpeakerRuntime>, job: &Job) -> Result<Transcript> {
    if options.speaker_count.is_some_and(|count| count == 0 || count > 20) { return Err("Choose between 1 and 20 speakers, or automatic detection.".into()); }
    if options.speakers && runtime.is_none() { return Err("Local speaker analysis is not installed. Turn off speaker labels or install the optional runtime and models.".into()); }
    job.phase("preparing_audio", None);
    if !["auto", "nl", "en", "de", "fr", "es", "it", "pt"].contains(&language) { return Err("Unsupported transcription language.".into()); }
    for (label, path) in [("whisper-cli", &config.whisper), ("FFmpeg", &config.ffmpeg), ("GGML model", &config.model)] {
        if !Path::new(path).is_absolute() || !Path::new(path).is_file() { return Err(format!("Choose a valid {label} file in transcription setup.")); }
    }
    let audio = audio.canonicalize().map_err(|e| format!("Could not read recording: {e}"))?;
    if !audio.is_file() { return Err("Choose an audio or video file.".into()); }
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let wav = temp.path().join("audio.wav");
    run(Command::new(&config.ffmpeg).args(["-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file,pipe", "-i"]).arg(&audio)
        .args(["-vn", "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le"]).arg(&wav), job, "Audio conversion", temp.path())?;
    let mut turns: Vec<Turn> = vec![];
    if options.speakers {
        job.phase("speakers", None);
        let runtime = runtime.ok_or("Speaker runtime unavailable")?;
        let script = temp.path().join("diarize.py");
        fs::write(&script, include_str!("diarize.py")).map_err(|e| e.to_string())?;
        let speaker_output = temp.path().join("speakers.json");
        run(Command::new(&runtime.python).arg(&script).arg("--audio").arg(&wav)
            .arg("--segmentation").arg(&runtime.segmentation).arg("--embedding").arg(&runtime.embedding)
            .arg("--speakers").arg(options.speaker_count.unwrap_or(0).to_string()).arg("--output").arg(&speaker_output), job, "Local speaker analysis", temp.path())?;
        turns = serde_json::from_slice(&fs::read(speaker_output).map_err(|e| e.to_string())?).map_err(|e| format!("Invalid speaker analysis: {e}"))?;
        if turns.iter().any(|turn| turn.end_ms <= turn.start_ms || turn.speaker == 0) { return Err("Speaker analysis returned invalid segments.".into()); }
    }
    job.phase("transcribing", None);
    let output = temp.path().join("transcript");
    let mut command = Command::new(&config.whisper);
    command.arg("-m").arg(&config.model).arg("-f").arg(&wav).args(["-l", language, "-mc", "0", "-sns", "-pp"]);
    // Reset context between windows and exclude silence when a local VAD model is available.
    // This prevents a bad segment from seeding repetition throughout a long recording.
    let vad = Path::new(&config.model).parent().unwrap_or(Path::new("")).join("ggml-silero-v6.2.0.bin");
    if vad.is_file() { command.arg("--vad").arg("--vad-model").arg(vad).args(["--vad-max-speech-duration-s", "30"]); }
    if options.speakers { command.arg("-ojf"); } else if options.timestamps { command.arg("-oj"); }
    command.args(["-otxt", "-of"]).arg(&output);
    run(&mut command, job, "whisper.cpp", temp.path())?;
    if job.cancel.load(Ordering::Relaxed) { return Err("Transcription cancelled.".into()); }
    let text = fs::read_to_string(output.with_extension("txt")).map_err(|e| format!("Could not read transcript: {e}"))?;
    if text.trim().is_empty() { return Err("No speech was found. Check the recording and selected language/model.".into()); }
    job.phase("formatting", None);
    let segments = if options.timestamps || options.speakers {
        let json = fs::read_to_string(output.with_extension("json")).map_err(|e| format!("Could not read timed transcript: {e}"))?;
        crate::transcription_segments::parse(&json, &turns, options.speakers)?
    } else { vec![] };
    let mut warnings = vec![];
    if options.speakers {
        warnings.push("Speaker labels are estimates for this recording. Review them against the audio; names are entered manually.".into());
        if segments.iter().any(|segment| segment.overlap) { warnings.push("Some segments contain mixed or overlapping speakers and are left unassigned.".into()); }
        if turns.is_empty() { warnings.push("No reliable speakers were detected.".into()); }
    }
    let speaker_count = turns.iter().map(|turn| turn.speaker).collect::<std::collections::BTreeSet<_>>().len();
    job.phase("complete", Some(100));
    Ok(Transcript { text: text.trim().to_owned(), segments, speaker_count, warnings })
}
#[tauri::command]
pub async fn transcription_start(app: tauri::AppHandle, state: tauri::State<'_, TranscriptionState>, audio: String, language: String, options: Option<Options>) -> Result<Transcript> {
    let path = config_path(&app)?;
    let runtime = SpeakerRuntime::in_folder(path.parent().ok_or("Invalid settings folder")?);
    let config = transcription_config(app)?;
    let cancel = Arc::new(Job::default());
    {
        let mut job = state.job.lock().map_err(|e| e.to_string())?;
        if job.is_some() { return Err("A transcription is already running.".into()); }
        *job = Some(cancel.clone());
    }
    let result = tauri::async_runtime::spawn_blocking(move || transcribe_detailed(&config, Path::new(&audio), &language, &options.unwrap_or_default(), runtime.as_ref(), &cancel)).await.map_err(|e| e.to_string());
    *state.job.lock().map_err(|e| e.to_string())? = None;
    result?
}
#[tauri::command]
pub fn transcription_cancel(state: tauri::State<'_, TranscriptionState>) -> Result<()> {
    if let Some(cancel) = state.job.lock().map_err(|e| e.to_string())?.as_ref() { cancel.stop(); }
    Ok(())
}
fn save_destination(mut path: PathBuf, extension: &str) -> Result<PathBuf> {
    if path.extension().is_none() {
        path.set_extension(extension);
        if path.exists() { return Err(format!("That file already exists. Choose its full .{extension} filename to confirm replacement in the save dialog.")); }
    } else if !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case(extension)) {
        return Err(format!("Choose a .{extension} filename."));
    }
    Ok(path)
}
#[tauri::command]
pub async fn transcription_save(app: tauri::AppHandle, markdown: String, filename: String, folder: Option<String>, directory: Option<String>) -> Result<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app.dialog().file().set_title("Save transcript as Markdown").set_file_name(&filename).add_filter("Markdown", &["md"]);
        if let Some(folder) = folder {
            let root = super::known_root(&app, &folder)?;
            let directory = directory.unwrap_or_default();
            let path = if directory.is_empty() { root } else { crate::files::resolve(&root, &directory, true)? };
            if !path.is_dir() { return Err("The transcript save folder is unavailable.".into()); }
            dialog = dialog.set_directory(path);
        }
        let Some(file) = dialog.blocking_save_file() else { return Ok(None); };
        let path = save_destination(file.into_path().map_err(|e| e.to_string())?, "md")?;
        let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid destination")?).map_err(|e| e.to_string())?;
        temp.write_all(markdown.as_bytes()).map_err(|e| e.to_string())?;
        temp.as_file().sync_all().map_err(|e| e.to_string())?;
        temp.persist(&path).map_err(|e| e.to_string())?;
        Ok(Some(path.to_string_lossy().into_owned()))
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    // Explicit opt-in integration check: uses real local tools and a model, never cloud APIs.
    #[test]
    #[ignore = "Requires local whisper.cpp, FFmpeg, a GGML model and an explicit audio fixture"]
    fn local_recording_smoke() {
        let config_path = std::env::var("NOTESDIVE_TRANSCRIPTION_CONFIG").expect("Set NOTESDIVE_TRANSCRIPTION_CONFIG");
        let config: Config = serde_json::from_slice(&fs::read(config_path).unwrap()).unwrap();
        let audio = std::env::var("NOTESDIVE_TRANSCRIPTION_AUDIO").expect("Set NOTESDIVE_TRANSCRIPTION_AUDIO");
        let output = std::env::var("NOTESDIVE_TRANSCRIPTION_OUTPUT").expect("Set NOTESDIVE_TRANSCRIPTION_OUTPUT");
        let language = std::env::var("NOTESDIVE_TRANSCRIPTION_LANGUAGE").unwrap_or_else(|_| "nl".into());
        let started = Instant::now();
        let text = if let Ok(details) = std::env::var("NOTESDIVE_TRANSCRIPTION_DETAILS") {
            let root = std::env::var("NOTESDIVE_DIARIZATION_ROOT").ok().map(PathBuf::from);
            let runtime = root.as_ref().and_then(|root| SpeakerRuntime::in_folder(root));
            let count = std::env::var("NOTESDIVE_SPEAKER_COUNT").ok().map(|value| value.parse::<u32>().unwrap());
            let options = Options { timestamps: true, speakers: runtime.is_some(), speaker_count: count };
            let result = transcribe_detailed(&config, Path::new(&audio), &language, &options, runtime.as_ref(), &Job::default()).unwrap();
            fs::write(details, serde_json::to_vec_pretty(&result).unwrap()).unwrap(); result.text
        } else { transcribe(&config, Path::new(&audio), &language, &Job::default()).unwrap() };
        assert!(!text.trim().is_empty());
        if let Ok(expected) = std::env::var("NOTESDIVE_TRANSCRIPTION_EXPECT") {
            assert!(text.to_lowercase().contains(&expected.to_lowercase()), "Expected phrase missing from transcript");
        }
        fs::write(output, &text).unwrap();
        println!("Local transcription succeeded: {} words, {:.1}s", text.split_whitespace().count(), started.elapsed().as_secs_f64());
    }
    #[test]
    fn progress_uses_engine_reports_only() {
        assert_eq!(progress_number("whisper_print_progress_callback: progress =  35%"), Some(35));
        assert_eq!(progress_number("NOTESDIVE_PROGRESS=81"), Some(81));
        assert_eq!(progress_number("progress = 99%"), None);
        assert_eq!(progress_number("NOTESDIVE_PROGRESS=200"), None);
    }
    #[test]
    fn rejects_missing_setup_and_invalid_language() {
        assert!(transcribe(&Config::default(), Path::new("missing"), "nl", &Job::default()).unwrap_err().contains("whisper-cli"));
        assert!(transcribe(&Config::default(), Path::new("missing"), "--help", &Job::default()).unwrap_err().contains("language"));
    }
    #[test]
    fn save_destinations_do_not_silently_change_existing_targets() {
        let temp = tempfile::tempdir().unwrap();
        let target = temp.path().join("transcript.md");
        assert_eq!(save_destination(temp.path().join("transcript"), "md").unwrap(), target);
        fs::write(&target, "original").unwrap();
        assert!(save_destination(temp.path().join("transcript"), "md").is_err());
        assert!(save_destination(temp.path().join("transcript.txt"), "md").is_err());
        assert_eq!(save_destination(target.clone(), "md").unwrap(), target);
        assert_eq!(fs::read_to_string(target).unwrap(), "original");
    }
    #[cfg(unix)]
    #[test]
    fn shutdown_reaps_the_process_and_removes_the_temporary_recording() {
        let recording = tempfile::NamedTempFile::new().unwrap();
        let path = recording.path().to_owned();
        let job = Arc::new(Job::default());
        *job.child.lock().unwrap() = Some(Command::new("/bin/sleep").arg("20").spawn().unwrap());
        let state = TranscriptionState { job: Mutex::new(Some(job.clone())), recording: Mutex::new(Some(recording)) };
        state.shutdown();
        assert!(job.cancel.load(Ordering::Relaxed));
        assert!(job.child.lock().unwrap().as_mut().unwrap().try_wait().unwrap().is_some());
        assert!(!path.exists());
    }
    #[cfg(unix)]
    #[test]
    fn pipeline_handles_spaces_results_failures_and_cancellation() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let converter = temp.path().join("fake ffmpeg");
        let whisper = temp.path().join("fake whisper");
        fs::write(&converter, "#!/bin/sh\nfor last; do :; done\nprintf audio > \"$last\"\n").unwrap();
        fs::write(&whisper, "#!/bin/sh\nfor last; do :; done\nprintf ' Hallo wereld. \\n' > \"$last.txt\"\n").unwrap();
        for file in [&converter, &whisper] { fs::set_permissions(file, fs::Permissions::from_mode(0o700)).unwrap(); }
        let audio = temp.path().join("recording $(no shell).m4a"); fs::write(&audio, "audio").unwrap();
        let model = temp.path().join("model.bin"); fs::write(&model, "model").unwrap();
        let config = Config { whisper: whisper.to_str().unwrap().into(), ffmpeg: converter.to_str().unwrap().into(), model: model.to_str().unwrap().into() };
        assert_eq!(transcribe(&config, &audio, "nl", &Job::default()).unwrap(), "Hallo wereld.");
        assert!(transcribe(&config, &audio, "nl", &Job { cancel: AtomicBool::new(true), ..Job::default() }).unwrap_err().contains("cancelled"));
        fs::write(&whisper, "#!/bin/sh\necho bad-model >&2\nexit 1\n").unwrap();
        assert!(transcribe(&config, &audio, "nl", &Job::default()).unwrap_err().contains("bad-model"));
        let cancel = Arc::new(Job::default()); let signal = cancel.clone();
        let worker = std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(150)); signal.stop(); });
        assert!(run(Command::new("/bin/sleep").arg("20"), &cancel, "sleep", temp.path()).unwrap_err().contains("cancelled"));
        worker.join().unwrap();
    }
}

fn create_transcript(root: &Path, directory: &str, source: &str, markdown: &str) -> Result<crate::files::Note> {
    let base = source.strip_suffix(".md").ok_or("Choose a Markdown transcript filename.")?;
    let stamp = base.strip_prefix("transcribt-").ok_or("Use a transcribt-YYYYMMDD-HHMM.md filename.")?;
    let (date, time) = stamp.split_once('-').ok_or("Invalid transcript filename.")?;
    if date.len() != 8 || time.len() != 4 || !date.bytes().chain(time.bytes()).all(|value| value.is_ascii_digit()) {
        return Err("Use a transcribt-YYYYMMDD-HHMM.md filename.".into());
    }
    let year: u32 = date[..4].parse().map_err(|_| "Invalid year")?;
    let month: u32 = date[4..6].parse().map_err(|_| "Invalid month")?;
    let day: u32 = date[6..].parse().map_err(|_| "Invalid day")?;
    let hour: u32 = time[..2].parse().map_err(|_| "Invalid hour")?;
    let minute: u32 = time[2..].parse().map_err(|_| "Invalid minute")?;
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month { 2 => if leap { 29 } else { 28 }, 4 | 6 | 9 | 11 => 30, 1 | 3 | 5 | 7 | 8 | 10 | 12 => 31, _ => 0 };
    if year == 0 || day == 0 || day > days || hour > 23 || minute > 59 { return Err("Invalid date or time in transcript filename.".into()); }
    for number in 1..=1000 {
        let suffix = if number == 1 { String::new() } else { format!("-{number}") };
        let filename = format!("{base}{suffix}.md");
        let relative = if directory.is_empty() { filename } else { format!("{directory}/{filename}") };
        match crate::files::create(root, &relative, markdown) {
            Ok(note) => return Ok(note),
            Err(_) if root.join(&relative).symlink_metadata().is_ok() => continue,
            Err(error) => return Err(error),
        }
    }
    Err("Too many transcripts with this name. Rename the recording or choose another folder.".into())
}
#[tauri::command]
pub async fn transcription_create_note(app: tauri::AppHandle, folder: String, directory: String, filename: String, markdown: String) -> Result<crate::files::Note> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = super::known_root(&app, &folder)?;
        create_transcript(&root, &directory, &filename, &markdown)
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn transcription_models(app: tauri::AppHandle) -> Result<Vec<String>> {
    let config = transcription_config(app.clone())?;
    let mut models = vec![];
    if !config.model.is_empty() { models.push(config.model); }
    let dir = config_path(&app)?.parent().ok_or("Invalid settings folder")?.join("models");
    if dir.is_dir() {
        for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
            let path = entry.map_err(|e| e.to_string())?.path();
            if path.is_file() && !path.file_name().is_some_and(|name| name.to_string_lossy().starts_with("ggml-silero-")) && path.extension().is_some_and(|ext| ext == "bin") { models.push(path.to_string_lossy().into_owned()); }
        }
    }
    models.sort(); models.dedup();
    Ok(models)
}
#[tauri::command]
pub fn transcription_select_model(app: tauri::AppHandle, model: String) -> Result<Config> {
    if !transcription_models(app.clone())?.contains(&model) { return Err("Choose an installed model or browse for a GGML model file.".into()); }
    let mut config = transcription_config(app.clone())?;
    config.model = model;
    let path = config_path(&app)?;
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid settings folder")?).map_err(|e| e.to_string())?;
    serde_json::to_writer(&mut temp, &config).map_err(|e| e.to_string())?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(path).map_err(|e| e.to_string())?;
    Ok(config)
}

#[cfg(test)]
mod destination_tests {
    use super::*;
    #[test]
    fn creates_transcripts_in_the_selected_subfolder_without_overwrites_or_escape() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        fs::create_dir(root.join("Meetings")).unwrap();
        let first = create_transcript(&root, "Meetings", "transcribt-20261118-1500.md", "# First").unwrap();
        assert_eq!(first.path, "Meetings/transcribt-20261118-1500.md");
        let second = create_transcript(&root, "Meetings", "transcribt-20261118-1500.md", "# Second").unwrap();
        assert_eq!(second.path, "Meetings/transcribt-20261118-1500-2.md");
        assert_eq!(fs::read_to_string(root.join(first.path)).unwrap(), "# First");
        assert!(create_transcript(&root, "Meetings", "transcribt-20260231-1500.md", "text").is_err());
        assert!(create_transcript(&root, "../escape", "transcribt-20261118-1500.md", "text").is_err());
        assert!(create_transcript(&root, "missing", "transcribt-20261118-1500.md", "text").is_err());
    }
}

#[tauri::command]
pub async fn transcription_update_note(app: tauri::AppHandle, folder: String, path: String, markdown: String, revision: String) -> Result<crate::files::Note> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = super::known_root(&app, &folder)?;
        crate::files::save(&root, &path, &markdown, &revision)
    }).await.map_err(|e| e.to_string())?
}
