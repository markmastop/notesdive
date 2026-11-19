//! Local mode is persisted natively and checked at each remote request boundary.
use std::sync::{atomic::{AtomicBool, Ordering}, Mutex};
use tauri::Manager;
static LOCAL: AtomicBool = AtomicBool::new(!cfg!(test));
static SAVE: Mutex<()> = Mutex::new(());
pub fn is_local() -> bool { LOCAL.load(Ordering::SeqCst) }
pub fn require_cloud() -> Result<(), String> {
    check_mode(is_local())
}
fn check_mode(local: bool) -> Result<(), String> {
    if local { Err("Cloud connections are disabled in local mode. Change AI provider to enable online services.".into()) } else { Ok(()) }
}
fn path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("network-mode.json"))
}
pub fn initialize(app: &tauri::AppHandle) {
    let local = path(app).ok().and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice::<bool>(&b).ok()).unwrap_or(true);
    LOCAL.store(local, Ordering::SeqCst);
}
#[tauri::command]
pub fn network_mode() -> bool { is_local() }
#[tauri::command]
pub fn set_network_mode(app: tauri::AppHandle, local: bool) -> Result<(), String> {
    let _guard = SAVE.lock().map_err(|e| e.to_string())?;
    let file = path(&app)?;
    std::fs::create_dir_all(file.parent().ok_or("Invalid settings directory")?).map_err(|e| e.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(file.parent().unwrap()).map_err(|e| e.to_string())?;
    std::io::Write::write_all(&mut temp, if local { b"true" } else { b"false" }).map_err(|e| e.to_string())?;
    temp.persist(file).map_err(|e| e.to_string())?;
    LOCAL.store(local, Ordering::SeqCst);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_mode_denies_remote_requests() {
        assert!(check_mode(true).unwrap_err().contains("disabled in local mode"));
        assert!(check_mode(false).is_ok());
    }
}
