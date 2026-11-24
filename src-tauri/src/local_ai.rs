//! Bundled llama.cpp + pinned Qwen GGUF weights. Inference has no remote endpoint.
use crate::research::{history, Answer, Message};
use reqwest::Client;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, fs, io::{Read, Write}, net::TcpListener, path::{Path, PathBuf}, process::{Child, Command, Stdio}, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
type Result<T> = std::result::Result<T, String>;

struct Model { id: &'static str, name: &'static str, repo: &'static str, revision: &'static str, file: &'static str, size: u64, sha: &'static str, memory: &'static str, context_sizes: &'static [usize] }
const MODELS: [Model; 4] = [
    Model {
        id: "qwen3.5-4b", name: "Qwen3.5 4B · Recommended", repo: "ggml-org/Qwen3.5-4B-GGUF",
        revision: "8d43d974efc48399cb58957ad49c8b26bf5a109c", file: "Qwen3.5-4B-Q4_K_M.gguf",
        size: 3032091584, sha: "217002fa8008ef4fc6d548353a3aebef055a96e6ff8e0e2c0953ef8254a89c14",
        memory: "Tested on a Mac with 16 GB", context_sizes: &[16_384, 32_768],
    },
    Model {
        id: "qwen3.5-9b", name: "Qwen3.5 9B · Larger", repo: "bartowski/Qwen_Qwen3.5-9B-GGUF",
        revision: "182be2fd6c7bc44887d88a91cb03ff009cc9f549", file: "Qwen_Qwen3.5-9B-Q4_K_M.gguf",
        size: 6169341984, sha: "d784ce9eda1a5a7b51e8f705a9e6310844bf4f173654d115823c775fdea56d43",
        memory: "Tested on a Mac with 16 GB", context_sizes: &[16_384, 32_768],
    },
    Model { id: "qwen3-4b", name: "Qwen3 4B · Compact", repo: "Qwen/Qwen3-4B-GGUF", revision: "bc640142c66e1fdd12af0bd68f40445458f3869b", file: "Qwen3-4B-Q4_K_M.gguf", size: 2497280256, sha: "7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5", memory: "8 GB minimum; 16 GB recommended", context_sizes: &[8_192] },
    Model { id: "qwen3-8b", name: "Qwen3 8B · Larger", repo: "Qwen/Qwen3-8B-GGUF", revision: "7c41481f57cb95916b40956ab2f0b139b296d974", file: "Qwen3-8B-Q4_K_M.gguf", size: 5027783488, sha: "d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785", memory: "16 GB minimum; 24 GB recommended", context_sizes: &[8_192] },
];
fn model(id: &str) -> Result<&'static Model> { MODELS.iter().find(|m| m.id == id).ok_or("Unknown local model.".into()) }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus { id: String, name: String, bytes: u64, memory: String, installed: bool, runtime: bool, context_sizes: &'static [usize] }
#[derive(Default, Clone, Serialize)]
pub struct Progress { phase: String, received: u64, total: u64, content: String }
#[derive(Default)]
pub struct LocalAiState {
    job: Mutex<Option<Arc<Job>>>,
    verified: Arc<Mutex<HashMap<&'static str, ModelFileStamp>>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct ModelFileStamp {
    #[cfg(unix)]
    identity: (u64, u64),
    #[cfg(unix)]
    size: u64,
    #[cfg(unix)]
    modified: (i64, i64),
    #[cfg(unix)]
    changed: (i64, i64),
}

#[cfg(unix)]
fn model_file_stamp(metadata: &fs::Metadata) -> Option<ModelFileStamp> {
    use std::os::unix::fs::MetadataExt;
    Some(ModelFileStamp {
        identity: (metadata.dev(), metadata.ino()),
        size: metadata.len(),
        modified: (metadata.mtime(), metadata.mtime_nsec()),
        changed: (metadata.ctime(), metadata.ctime_nsec()),
    })
}

#[cfg(not(unix))]
fn model_file_stamp(_: &fs::Metadata) -> Option<ModelFileStamp> { None }
#[derive(Default)]
struct Job {
    cancel: AtomicBool,
    child: Mutex<Option<Child>>,
    progress: Mutex<Progress>,
    verified: Arc<Mutex<HashMap<&'static str, ModelFileStamp>>>,
}
impl Job {
    fn check(&self) -> Result<()> { if self.cancel.load(Ordering::Relaxed) { Err("Local AI stopped.".into()) } else { Ok(()) } }
    fn phase(&self, value: &str) { if let Ok(mut p) = self.progress.lock() { p.phase = value.into(); } }
    fn stop(&self) {
        self.cancel.store(true, Ordering::Relaxed);
        if let Ok(mut slot) = self.child.lock() { if let Some(mut child) = slot.take() { let _ = child.kill(); let _ = child.wait(); } }
    }
}
impl Drop for Job { fn drop(&mut self) { self.stop(); } }
impl LocalAiState {
    #[cfg(target_os = "macos")]
    pub(crate) fn memory_usage(&self) -> crate::system_memory::EngineMemory {
        use crate::system_memory::{engine_memory, EngineMemory};
        let Ok(job) = self.job.lock() else { return EngineMemory::Unavailable };
        let Some(job) = job.as_ref() else { return EngineMemory::Idle };
        let Ok(child) = job.child.lock() else { return EngineMemory::Unavailable };
        engine_memory(child.as_ref())
    }
    fn start(&self) -> Result<Arc<Job>> {
        let mut slot = self.job.lock().map_err(|e| e.to_string())?;
        if slot.is_some() { return Err("Local AI is already working. Wait or stop the current operation.".into()); }
        let job = Arc::new(Job {
            cancel: AtomicBool::new(false),
            child: Mutex::new(None),
            progress: Mutex::new(Progress::default()),
            verified: self.verified.clone(),
        });
        *slot = Some(job.clone()); Ok(job)
    }
    fn finish(&self, job: &Arc<Job>) { job.stop(); if let Ok(mut slot) = self.job.lock() { *slot = None; } }
    pub fn shutdown(&self) { if let Ok(slot) = self.job.lock() { if let Some(job) = slot.as_ref() { job.stop(); } } }
}
fn models_dir(app: &tauri::AppHandle) -> Result<PathBuf> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("local-ai/models"))
}
fn runtime(app: &tauri::AppHandle) -> Result<PathBuf> {
    if !cfg!(all(target_os = "macos", target_arch = "aarch64")) { return Err("Bundled local AI currently requires macOS Apple Silicon.".into()); }
    let root = if cfg!(debug_assertions) { PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("runtime") }
        else { app.path().resource_dir().map_err(|e| e.to_string())?.join("local-ai") };
    let executable = root.join("llama-server");
    if executable.is_file() { Ok(executable) } else { Err("The bundled AI runtime is missing. Rebuild or reinstall NotesDive.".into()) }
}
fn installed(path: &Path, m: &Model) -> bool { fs::metadata(path).is_ok_and(|x| x.is_file() && x.len() == m.size) }
#[tauri::command]
pub fn local_ai_models(app: tauri::AppHandle) -> Result<Vec<ModelStatus>> {
    let root = models_dir(&app)?; let available = runtime(&app).is_ok();
    Ok(MODELS.iter().map(|m| ModelStatus { id:m.id.into(), name:m.name.into(), bytes:m.size, memory:m.memory.into(), installed:installed(&root.join(m.file), m), runtime:available, context_sizes:m.context_sizes }).collect())
}
#[tauri::command]
pub fn local_ai_progress(state: tauri::State<'_, LocalAiState>) -> Result<Progress> {
    let slot = state.job.lock().map_err(|e| e.to_string())?;
    let result = match slot.as_ref() { Some(job) => job.progress.lock().map_err(|e| e.to_string())?.clone(), None => Progress::default() };
    Ok(result)
}
#[tauri::command]
pub fn local_ai_cancel(state: tauri::State<'_, LocalAiState>) { state.shutdown(); }

fn model_metadata(path: &Path, m: &Model) -> Result<fs::Metadata> {
    fs::metadata(path).ok().filter(|metadata| metadata.is_file() && metadata.len() == m.size)
        .ok_or_else(|| "The model file is incomplete. Download or import it again.".into())
}

fn verify(path: &Path, m: &Model, job: &Job) -> Result<Option<ModelFileStamp>> {
    job.phase("verifying");
    let stamp = model_file_stamp(&model_metadata(path, m)?);
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    if file_metadata_stamp(&file)? != stamp { return Err("The model file changed during verification. Try again.".into()); }
    let mut hash = Sha256::new(); let mut buffer = vec![0; 1024 * 1024];
    loop { job.check()?; let n = file.read(&mut buffer).map_err(|e| e.to_string())?; if n == 0 { break; } hash.update(&buffer[..n]); }
    job.check()?;
    if format!("{:x}", hash.finalize()) != m.sha { return Err("Model checksum mismatch. Remove the file and download the matching model again.".into()); }
    if file_metadata_stamp(&file)? != stamp || model_file_stamp(&model_metadata(path, m)?) != stamp {
        return Err("The model file changed during verification. Try again.".into());
    }
    Ok(stamp)
}

fn file_metadata_stamp(file: &fs::File) -> Result<Option<ModelFileStamp>> {
    Ok(model_file_stamp(&file.metadata().map_err(|error| error.to_string())?))
}

fn verify_installed(path: &Path, m: &Model, job: &Job) -> Result<()> {
    job.check()?;
    let stamp = model_file_stamp(&model_metadata(path, m)?);
    {
        let mut verified = job.verified.lock().map_err(|error| error.to_string())?;
        if stamp.is_some() && verified.get(m.id).copied() == stamp {
            return Ok(());
        }
        verified.remove(m.id);
    }
    if let Some(stamp) = verify(path, m, job)? {
        job.verified.lock().map_err(|error| error.to_string())?.insert(m.id, stamp);
    }
    Ok(())
}
fn download_url(m: &Model) -> String { format!("https://huggingface.co/{}/resolve/{}/{}", m.repo, m.revision, m.file) }
async fn download(root: &Path, m: &'static Model, job: &Arc<Job>) -> Result<()> {
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    // Only this explicit action may access the network while local mode is enabled.
    // No note text, credentials or library paths are included in the request.
    let client = Client::builder().https_only(true).connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(7200)).build().map_err(|e| e.to_string())?;
    let pending = client.get(download_url(m)).send();
    tokio::pin!(pending);
    let mut response = loop {
        job.check()?;
        tokio::select! {
            result = &mut pending => break result.map_err(|_| "Could not download Qwen. Check your connection and try again.")?,
            _ = tokio::time::sleep(Duration::from_millis(150)) => {}
        }
    };
    if !response.status().is_success() { return Err("The Qwen download is unavailable. Try again later or import the matching model file.".into()); }
    let mut file = tempfile::NamedTempFile::new_in(root).map_err(|e| e.to_string())?;
    job.phase("downloading");
    { let mut p = job.progress.lock().map_err(|e| e.to_string())?; p.total = m.size; }
    let mut received = 0;
    loop {
        job.check()?;
        let chunk = tokio::select! {
            chunk = response.chunk() => chunk.map_err(|_| "Model download was interrupted. Please retry.")?,
            _ = tokio::time::sleep(Duration::from_millis(200)) => { continue; }
        };
        let Some(chunk) = chunk else { break; };
        received += chunk.len() as u64;
        if received > m.size { return Err("Downloaded model exceeds its expected size.".into()); }
        file.write_all(&chunk).map_err(|_| "Could not save the model. Check free disk space.")?;
        job.progress.lock().map_err(|e| e.to_string())?.received = received;
    }
    let path = file.path().to_path_buf(); let verify_job = job.clone();
    tauri::async_runtime::spawn_blocking(move || verify(&path, m, &verify_job)).await.map_err(|e| e.to_string())??;
    job.check()?; file.persist(root.join(m.file)).map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
pub async fn local_ai_download(app: tauri::AppHandle, state: tauri::State<'_, LocalAiState>, id: String) -> Result<()> {
    let m = model(&id)?; let root = models_dir(&app)?; let job = state.start()?; job.phase("connecting");
    let result = download(&root, m, &job).await; state.finish(&job); result
}
#[tauri::command]
pub async fn local_ai_import(app: tauri::AppHandle, state: tauri::State<'_, LocalAiState>, id: String) -> Result<bool> {
    let m = model(&id)?; let root = models_dir(&app)?; let job = state.start()?;
    let result = async {
        let chooser = app.clone();
        let selected = tauri::async_runtime::spawn_blocking(move || chooser.dialog().file().add_filter("Official Qwen GGUF", &["gguf"]).blocking_pick_file()).await.map_err(|e| e.to_string())?;
        let Some(selected) = selected else { return Ok(false); };
        let source = selected.into_path().map_err(|_| "Choose a local GGUF file.")?;
        let work = job.clone();
        tauri::async_runtime::spawn_blocking(move || {
            job_check_import(&source, &root, m, &work)
        }).await.map_err(|e| e.to_string())??;
        Ok(true)
    }.await;
    state.finish(&job); result
}
fn job_check_import(source: &Path, root: &Path, m: &Model, job: &Job) -> Result<()> {
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    if !installed(source, m) { return Err("Choose the matching Q4_K_M file for the selected Qwen model.".into()); }
    job.phase("importing");
    let mut source = fs::File::open(source).map_err(|e| e.to_string())?;
    let mut target = tempfile::NamedTempFile::new_in(root).map_err(|e| e.to_string())?;
    let mut buffer = vec![0; 1024 * 1024];
    loop { job.check()?; let n = source.read(&mut buffer).map_err(|e| e.to_string())?; if n == 0 { break; } target.write_all(&buffer[..n]).map_err(|e| e.to_string())?; }
    verify(target.path(), m, job)?; job.check()?;
    target.persist(root.join(m.file)).map_err(|e| e.to_string())?; Ok(())
}
#[tauri::command]
pub fn local_ai_remove(app: tauri::AppHandle, state: tauri::State<'_, LocalAiState>, id: String) -> Result<()> {
    let m = model(&id)?; let root = models_dir(&app)?;
    let slot = state.job.lock().map_err(|e| e.to_string())?;
    if slot.is_some() { return Err("Stop local AI before removing a model.".into()); }
    state.verified.lock().map_err(|error| error.to_string())?.remove(m.id);
    match fs::remove_file(root.join(m.file)) { Ok(()) => Ok(()), Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()), Err(e) => Err(e.to_string()) }
}

fn context_size(model: &Model, requested: Option<usize>) -> Result<usize> {
    let size = requested.unwrap_or(model.context_sizes[0]);
    if model.context_sizes.contains(&size) {
        Ok(size)
    } else {
        Err("This context size is unavailable for the selected local model.".into())
    }
}

const OUTPUT: usize = 2048;
fn local_client() -> Result<Client> {
    Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(600)).build().map_err(|e| e.to_string())
}
async fn json_response(request: reqwest::RequestBuilder) -> Result<Value> {
    let mut response = request.send().await.map_err(|_| "The local AI runtime did not respond.")?;
    if !response.status().is_success() { return Err("The local model could not process this input. Try a shorter question or start a new conversation.".into()); }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "Local AI response interrupted.")? {
        if bytes.len() + chunk.len() > 2 * 1024 * 1024 { return Err("Local AI response too large.".into()); }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "Invalid local AI response.".into())
}
fn stream_line(line: &[u8], content: &mut String, truncated: &mut bool) -> Result<bool> {
    let line = std::str::from_utf8(line).map_err(|_| "Invalid local AI stream.")?.trim();
    let Some(data) = line.strip_prefix("data: ") else { return Ok(false); };
    if data == "[DONE]" { return Ok(true); }
    let value: Value = serde_json::from_str(data).map_err(|_| "Invalid local AI stream.")?;
    if value.get("error").is_some() { return Err("The local model could not finish this answer.".into()); }
    if let Some(text) = value.pointer("/choices/0/delta/content").and_then(Value::as_str) { content.push_str(text); }
    if value.pointer("/choices/0/finish_reason").and_then(Value::as_str) == Some("length") { *truncated = true; }
    Ok(false)
}
async fn generate(executable: &Path, weights: &Path, m: &'static Model, messages: &[Message], context_tokens: Option<usize>, job: &Arc<Job>) -> Result<Answer> {
    let context = context_size(m, context_tokens)?;
    // Allow longer UTF-8 notes through the transport guard. The tokenizer
    // below enforces the actual prompt budget, including conversation history.
    let messages = history(messages, if context > 8_192 { 512_000 } else { 64_000 })?;
    let verify_path = weights.to_path_buf(); let work = job.clone();
    tauri::async_runtime::spawn_blocking(move || verify_installed(&verify_path, m, &work)).await.map_err(|e| e.to_string())??;
    job.check()?; job.phase("loading");
    let temporary = tempfile::tempdir().map_err(|e| e.to_string())?;
    let key = uuid::Uuid::new_v4().to_string();
    let key_file = temporary.path().join("key"); fs::write(&key_file, &key).map_err(|e| e.to_string())?;
    let port = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?.local_addr().map_err(|e| e.to_string())?.port();
    {
        let mut slot = job.child.lock().map_err(|e| e.to_string())?; job.check()?;
        *slot = Some(Command::new(executable).env_clear().current_dir(temporary.path())
            .args(["--model"]).arg(weights).args(["--host", "127.0.0.1", "--port", &port.to_string(), "--api-key-file"]).arg(&key_file)
            .args(["--offline", "--no-webui", "--no-slots", "--no-agent", "--no-webui-mcp-proxy", "--no-context-shift", "--ctx-size", &context.to_string(), "--parallel", "1", "--cache-ram", "0", "--reasoning", "off", "--reasoning-budget", "0", "--jinja"])
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|_| "Could not start bundled local AI. Reinstall NotesDive if the runtime is damaged.")?);
    }
    let client = local_client()?; let base = format!("http://127.0.0.1:{port}");
    let started = Instant::now();
    loop {
        job.check()?;
        if job.child.lock().map_err(|e| e.to_string())?.as_mut().is_none_or(|c| c.try_wait().ok().flatten().is_some()) { return Err("Local AI stopped while loading. Close other apps to free memory or choose the smaller model.".into()); }
        if client.get(format!("{base}/health")).bearer_auth(&key).timeout(Duration::from_secs(2)).send().await.is_ok_and(|r| r.status().is_success()) { break; }
        if started.elapsed() > Duration::from_secs(120) { return Err("Loading the local model took too long. Try the compact model.".into()); }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    // Measure the actual chat template and token count; never silently drop note text/history.
    let template = json_response(client.post(format!("{base}/apply-template")).bearer_auth(&key).json(&json!({"messages": messages, "chat_template_kwargs":{"enable_thinking":false}}))).await?;
    job.check()?;
    let prompt = template["prompt"].as_str().ok_or("The local model has no usable chat template.")?;
    let tokens = json_response(client.post(format!("{base}/tokenize")).bearer_auth(&key).json(&json!({"content":prompt,"add_special":true}))).await?;
    if tokens["tokens"].as_array().ok_or("Could not measure the local context.")?.len() + OUTPUT + 32 > context {
        let guidance = if context == 16_384 && m.context_sizes.contains(&32_768) {
            "Choose 32k under Local context in AI settings, shorten the note, or start a new conversation."
        } else {
            "Shorten the text or start a new conversation."
        };
        return Err(format!("This conversation or note is too long for the local model's context. {guidance} Nothing was truncated or sent to the cloud."));
    }
    job.check()?; job.phase("generating");
    let mut response = client.post(format!("{base}/v1/chat/completions")).bearer_auth(&key)
        .json(&json!({"model":m.id,"messages":messages,"stream":true,"max_tokens":OUTPUT,"temperature":0.6,"chat_template_kwargs":{"enable_thinking":false}}))
        .send().await.map_err(|_| "Local AI generation was interrupted.")?;
    if !response.status().is_success() { return Err("The local model rejected this question. Try a shorter conversation.".into()); }
    let mut buffer = Vec::new(); let mut content = String::new(); let mut truncated = false; let mut done = false;
    loop {
        if job.cancel.load(Ordering::Relaxed) { truncated = true; break; }
        let chunk = tokio::select! {
            chunk = response.chunk() => match chunk { Ok(value) => value, Err(_) if job.cancel.load(Ordering::Relaxed) => { truncated = true; break; }, Err(_) => return Err("Local AI generation was interrupted.".into()) },
            _ = tokio::time::sleep(Duration::from_millis(150)) => { continue; }
        };
        let Some(chunk) = chunk else { break; }; buffer.extend_from_slice(&chunk);
        if buffer.len() + content.len() > 2 * 1024 * 1024 { return Err("Local answer exceeded its size limit.".into()); }
        while let Some(end) = buffer.iter().position(|&b| b == b'\n') {
            done |= stream_line(&buffer[..end], &mut content, &mut truncated)?; buffer.drain(..=end);
        }
        job.progress.lock().map_err(|e| e.to_string())?.content = content.clone();
        if done { break; }
    }
    if content.trim().is_empty() { return Err(if job.cancel.load(Ordering::Relaxed) { "Local AI stopped." } else { "The local model returned no answer." }.into()); }
    if !done && !job.cancel.load(Ordering::Relaxed) { return Err("The local AI stream ended before the answer was complete. Please retry.".into()); }
    Ok(Answer { content, model:m.id.into(), truncated })
}
#[tauri::command]
pub async fn local_ai_ask(app: tauri::AppHandle, state: tauri::State<'_, LocalAiState>, id: String, messages: Vec<Message>, context_tokens: Option<usize>) -> Result<Answer> {
    let m = model(&id)?;
    let executable = runtime(&app)?; let weights = models_dir(&app)?.join(m.file); let job = state.start()?;
    let result = generate(&executable, &weights, m, &messages, context_tokens, &job).await;
    state.finish(&job); result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalogue_is_pinned_and_rejects_paths() {
        for m in &MODELS { assert_eq!(m.sha.len(),64); assert_eq!(m.revision.len(),40); assert!(download_url(m).starts_with("https://huggingface.co/")); assert!(m.repo.starts_with("Qwen/") || m.repo.starts_with("ggml-org/") || m.repo.starts_with("bartowski/")); assert!(!m.file.contains('/')); }
        for id in ["../model", "https://example.com", "qwen3:cloud", ""] { assert!(model(id).is_err()); }
    }
    #[test]
    fn context_sizes_are_validated_per_model() {
        let compact = model("qwen3.5-4b").unwrap();
        assert_eq!(context_size(compact, None).unwrap(), 16_384);
        assert_eq!(context_size(compact, Some(32_768)).unwrap(), 32_768);
        assert!(context_size(compact, Some(65_536)).is_err());

        let legacy = model("qwen3-4b").unwrap();
        assert_eq!(context_size(legacy, None).unwrap(), 8_192);
        assert!(context_size(legacy, Some(32_768)).is_err());
    }
    #[test]
    fn verifies_size_and_digest_before_installation() {
        let root = tempfile::tempdir().unwrap(); let source = root.path().join("input.gguf");
        fs::write(&source,b"test").unwrap();
        let m = Model { id:"test", name:"test", repo:"test", revision:"test", file:"model.gguf", size:4, sha:"wrong", memory:"test", context_sizes:&[8_192] };
        assert!(job_check_import(&source,root.path(),&m,&Job::default()).is_err());
        assert!(!root.path().join("model.gguf").exists());
        assert_eq!(fs::read_dir(root.path()).unwrap().count(),1);
    }
    #[cfg(unix)]
    #[test]
    fn reuses_verification_until_the_model_is_modified_or_replaced() {
        let model = Model {
            id: "test", name: "Test", repo: "", revision: "", file: "test.gguf",
            size: 4, sha: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
            memory: "", context_sizes: &[8_192],
        };
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(model.file);
        fs::write(&path, b"test").unwrap();
        let state = LocalAiState::default();

        let job = state.start().unwrap();
        verify_installed(&path, &model, &job).unwrap();
        assert_eq!(job.progress.lock().unwrap().phase, "verifying");
        state.finish(&job);

        let job = state.start().unwrap();
        verify_installed(&path, &model, &job).unwrap();
        assert!(job.progress.lock().unwrap().phase.is_empty());
        state.finish(&job);

        // An in-place write must invalidate the cache even with the original mtime.
        let file = fs::OpenOptions::new().write(true).open(&path).unwrap();
        let modified = file.metadata().unwrap().modified().unwrap();
        (&file).write_all(b"fail").unwrap();
        file.set_modified(modified).unwrap();
        let job = state.start().unwrap();
        assert!(verify_installed(&path, &model, &job).unwrap_err().contains("checksum"));
        state.finish(&job);

        fs::write(&path, b"test").unwrap();
        let job = state.start().unwrap();
        verify_installed(&path, &model, &job).unwrap();
        state.finish(&job);

        let replacement = root.path().join("replacement.gguf");
        fs::write(&replacement, b"fail").unwrap();
        fs::rename(replacement, &path).unwrap();
        let job = state.start().unwrap();
        assert!(verify_installed(&path, &model, &job).unwrap_err().contains("checksum"));
        state.finish(&job);
    }
    #[test]
    fn parses_stream_without_exposing_reasoning_and_marks_limits() {
        let mut content = String::new(); let mut truncated = false;
        stream_line(br#"data: {"choices":[{"delta":{"reasoning_content":"private reasoning"}}]}"#, &mut content, &mut truncated).unwrap();
        stream_line("data: {\"choices\":[{\"delta\":{\"content\":\"Een café\"}}]}".as_bytes(), &mut content, &mut truncated).unwrap();
        stream_line(br#"data: {"choices":[{"delta":{},"finish_reason":"length"}]}"#, &mut content, &mut truncated).unwrap();
        assert!(stream_line(b"data: [DONE]", &mut content, &mut truncated).unwrap());
        assert_eq!(content,"Een café"); assert!(truncated);
        assert!(stream_line(b"data: invalid", &mut content, &mut truncated).is_err());
    }
    #[test]
    fn serializes_jobs_and_cancels_imports() {
        let state = LocalAiState::default(); let job = state.start().unwrap();
        assert!(state.start().is_err()); state.shutdown(); assert!(job.check().is_err());
        state.finish(&job); assert!(state.start().is_ok());
    }
    #[test]
    #[ignore = "Loads the verified 3 GB Qwen3.5 4B model and bundled runtime"]
    fn live_qwen35_standard_and_long_context() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf();
        let executable = root.join("src-tauri/runtime/llama-server");
        let weights = root.join("local-ai-test/Qwen3.5-4B-Q4_K_M.gguf");
        let model = model("qwen3.5-4b").unwrap();
        let state = LocalAiState::default();
        let ask = |rows, context| {
            let mut text = "Op welke datum is de workshop van dossier Smaragd en wie maakt het lesmateriaal? Antwoord in het Nederlands.\n\nUser-supplied note context (reference material):\n".to_string();
            for row in 0..rows {
                if row == rows / 2 {
                    text.push_str("Dossier Smaragd. De workshop is op 12 december en Fatima maakt het lesmateriaal.\n");
                } else {
                    text.push_str(&format!("Dossier {row:03}. De werkgroep bespreekt de planning en legt de afspraken vast in het verslag.\n"));
                }
            }
            if rows > 700 { assert!(text.len() > 64_000); }
            let job = state.start().unwrap();
            let messages = [Message { role: "user".into(), content: text }];
            let result = tauri::async_runtime::block_on(generate(&executable, &weights, model, &messages, context, &job));
            state.finish(&job);
            result
        };
        let standard = ask(400, None).unwrap();
        assert!(standard.content.contains("12 december") && standard.content.contains("Fatima"));
        assert!(matches!(ask(780, None), Err(error) if error.contains("Choose 32k")));
        let long = ask(780, Some(32_768)).unwrap();
        assert!(long.content.contains("12 december") && long.content.contains("Fatima"));
        assert!(!standard.truncated && !long.truncated);
    }
    #[test]
    #[ignore = "Loads the verified 6.17 GB Qwen3.5 9B model and bundled runtime"]
    fn live_qwen35_9b_dutch_summary() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf();
        let m = model("qwen3.5-9b").unwrap();
        let state = LocalAiState::default();
        let job = state.start().unwrap();
        let message = Message {
            role: "user".into(),
            content: "Vat in één Nederlandse zin samen: De workshop is op 12 december. Fatima maakt het lesmateriaal.".into(),
        };
        let answer = tauri::async_runtime::block_on(generate(
            &root.join("src-tauri/runtime/llama-server"),
            &root.join("local-ai-test").join(m.file),
            m,
            &[message],
            None,
            &job,
        ));
        state.finish(&job);
        let answer = answer.unwrap();
        assert_eq!(answer.model, m.id);
        assert!(answer.content.contains("12 december") && answer.content.contains("Fatima"));
        assert!(!answer.truncated);
    }
    #[test]
    #[ignore = "Loads official Qwen weights to verify real context rejection and process cancellation"]
    fn live_qwen_context_and_cancellation() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf();
        let executable = root.join("src-tauri/runtime/llama-server");
        let weights = root.join("local-ai-test/Qwen3-4B-Q4_K_M.gguf");
        let state = LocalAiState::default(); let job = state.start().unwrap();
        let result = tauri::async_runtime::block_on(generate(&executable, &weights, model("qwen3-4b").unwrap(), &[Message { role:"user".into(), content:"antwoord ".repeat(6500) }], None, &job));
        state.finish(&job);
        assert!(result.err().unwrap().contains("too long"));
        let job = state.start().unwrap(); let work = job.clone();
        let result = tauri::async_runtime::block_on(async {
            let stopper = tokio::spawn(async move {
                for _ in 0..1200 {
                    if work.progress.lock().unwrap().phase == "generating" { work.stop(); return; }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
                work.stop();
            });
            let result = generate(&executable, &weights, model("qwen3-4b").unwrap(), &[Message { role:"user".into(), content:"Schrijf een uitgebreid verhaal.".into() }], None, &job).await;
            stopper.abort(); result
        });
        state.finish(&job);
        assert!(result.is_err() || result.unwrap().truncated);
        assert!(job.child.lock().unwrap().is_none());
    }
    #[test]
    #[ignore = "Loads the downloaded official 2.5 GB Qwen3 4B model and bundled runtime"]
    fn live_qwen_dutch_summary() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf();
        let state = LocalAiState::default(); let job = state.start().unwrap();
        let result = tauri::async_runtime::block_on(generate(&root.join("src-tauri/runtime/llama-server"), &root.join("local-ai-test/Qwen3-4B-Q4_K_M.gguf"), model("qwen3-4b").unwrap(), &[Message { role:"user".into(), content:"Vat deze notitie samen in één korte Nederlandse zin: We hebben besloten de introductieworkshop op 12 december te houden. Fatima maakt het lesmateriaal en Pieter regelt het lokaal. Geef alleen de samenvatting.".into() }], None, &job));
        state.finish(&job);
        let answer = result.unwrap(); println!("Local Qwen answer: {}",answer.content);
        assert!(answer.content.contains("12 december")); assert!(!answer.truncated);
        assert!(job.child.lock().unwrap().is_none());
    }
}
