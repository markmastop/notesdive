//! Optional, offline transcription using user-installed whisper.cpp and FFmpeg.
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::{Path, PathBuf}, process::{Child, Command, Stdio}, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

type Result<T> = std::result::Result<T, String>;
#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Config { whisper: String, ffmpeg: String, model: String }
#[derive(Default)]
pub struct TranscriptionState { job: Mutex<Option<Arc<Job>>>, recording: Mutex<Option<tempfile::NamedTempFile>> }
#[derive(Default)]
struct Job { cancel: AtomicBool, child: Mutex<Option<Child>> }
impl Job {
    fn stop(&self) {
        self.cancel.store(true, Ordering::Relaxed);
        if let Ok(mut child) = self.child.lock() {
            if let Some(child) = child.as_mut() { let _ = child.kill(); let _ = child.wait(); }
        }
    }
}
impl TranscriptionState {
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
            "audio" => dialog.set_title("Choose an audio or video recording").add_filter("Recordings", &["wav", "mp3", "m4a", "mp4", "ogg", "flac", "webm", "aac", "mov", "aiff", "opus"]),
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
    let started = Instant::now();
    let status = loop {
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
fn transcribe(config: &Config, audio: &Path, language: &str, job: &Job) -> Result<String> {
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
    let output = temp.path().join("transcript");
    let mut command = Command::new(&config.whisper);
    command.arg("-m").arg(&config.model).arg("-f").arg(&wav).args(["-l", language, "-mc", "0", "-sns"]);
    // Reset context between windows and exclude silence when a local VAD model is available.
    // This prevents a bad segment from seeding repetition throughout a long recording.
    let vad = Path::new(&config.model).parent().unwrap_or(Path::new("")).join("ggml-silero-v6.2.0.bin");
    if vad.is_file() { command.arg("--vad").arg("--vad-model").arg(vad).args(["--vad-max-speech-duration-s", "30"]); }
    command.args(["-otxt", "-of"]).arg(&output);
    run(&mut command, job, "whisper.cpp", temp.path())?;
    if job.cancel.load(Ordering::Relaxed) { return Err("Transcription cancelled.".into()); }
    let text = fs::read_to_string(output.with_extension("txt")).map_err(|e| format!("Could not read transcript: {e}"))?;
    if text.trim().is_empty() { return Err("No speech was found. Check the recording and selected language/model.".into()); }
    Ok(text.trim().to_owned())
}
#[tauri::command]
pub async fn transcription_start(app: tauri::AppHandle, state: tauri::State<'_, TranscriptionState>, audio: String, language: String) -> Result<String> {
    let config = transcription_config(app)?;
    let cancel = Arc::new(Job::default());
    {
        let mut job = state.job.lock().map_err(|e| e.to_string())?;
        if job.is_some() { return Err("A transcription is already running.".into()); }
        *job = Some(cancel.clone());
    }
    let result = tauri::async_runtime::spawn_blocking(move || transcribe(&config, Path::new(&audio), &language, &cancel)).await.map_err(|e| e.to_string());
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
pub async fn transcription_save(app: tauri::AppHandle, markdown: String) -> Result<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app.dialog().file().set_title("Save transcript as Markdown").set_file_name("transcript.md").add_filter("Markdown", &["md"]).blocking_save_file() else { return Ok(None); };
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
        let started = Instant::now();
        let text = transcribe(&config, Path::new(&audio), "nl", &Job::default()).unwrap();
        assert!(!text.trim().is_empty());
        if let Ok(expected) = std::env::var("NOTESDIVE_TRANSCRIPTION_EXPECT") {
            assert!(text.to_lowercase().contains(&expected.to_lowercase()), "Expected phrase missing from transcript");
        }
        fs::write(output, &text).unwrap();
        println!("Local transcription succeeded: {} words, {:.1}s", text.split_whitespace().count(), started.elapsed().as_secs_f64());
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
    let name = source.rsplit(['/', '\\']).next().unwrap_or("Recording");
    let stem = name.rsplit_once('.').map(|(stem, _)| stem).unwrap_or(name);
    let safe: String = stem.chars().take(120).map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c }).collect();
    let safe = safe.trim_matches([' ', '.']);
    let safe = if safe.is_empty() { "Recording" } else { safe };
    for number in 1..=1000 {
        let suffix = if number == 1 { String::new() } else { format!(" ({number})") };
        let filename = format!("{safe} - transcript{suffix}.md");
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
pub async fn transcription_create_note(app: tauri::AppHandle, folder: String, directory: String, source: String, markdown: String) -> Result<crate::files::Note> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = super::known_root(&app, &folder)?;
        create_transcript(&root, &directory, &source, &markdown)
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
        let first = create_transcript(&root, "Meetings", "/audio/Team: review.mp3", "# First").unwrap();
        assert_eq!(first.path, "Meetings/Team_ review - transcript.md");
        let second = create_transcript(&root, "Meetings", "/audio/Team: review.mp3", "# Second").unwrap();
        assert_eq!(second.path, "Meetings/Team_ review - transcript (2).md");
        assert_eq!(fs::read_to_string(root.join(first.path)).unwrap(), "# First");
        assert!(create_transcript(&root, "../escape", "audio.mp3", "text").is_err());
        assert!(create_transcript(&root, "missing", "audio.mp3", "text").is_err());
    }
}
