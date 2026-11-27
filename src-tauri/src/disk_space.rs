use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskSpace {
    free_bytes: u64,
    total_bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskUsagePart {
    name: String,
    bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskUsage {
    path: String,
    total_bytes: u64,
    parts: Vec<DiskUsagePart>,
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// Space on the volume that holds NotesDive's data, or its nearest existing parent.
#[cfg(target_os = "macos")]
fn volume_space(path: &Path) -> Result<DiskSpace, String> {
    use std::ffi::CString;
    use std::mem::MaybeUninit;
    use std::os::unix::ffi::OsStrExt;
    let existing = path.ancestors().find(|candidate| candidate.exists()).unwrap_or(Path::new("/"));
    let c_path = CString::new(existing.as_os_str().as_bytes()).map_err(|e| e.to_string())?;
    let mut stats = MaybeUninit::<libc::statvfs>::uninit();
    // statvfs fills the caller's buffer for an existing, NUL-terminated path.
    if unsafe { libc::statvfs(c_path.as_ptr(), stats.as_mut_ptr()) } != 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let stats = unsafe { stats.assume_init() };
    let block = stats.f_frsize as u64;
    Ok(DiskSpace { free_bytes: stats.f_bavail as u64 * block, total_bytes: stats.f_blocks as u64 * block })
}

#[cfg(not(target_os = "macos"))]
fn volume_space(_path: &Path) -> Result<DiskSpace, String> {
    Err("Disk space is not available on this platform.".into())
}

fn folder_size(path: &Path) -> u64 {
    walkdir::WalkDir::new(path)
        .follow_links(false)
        .into_iter()
        .filter_map(Result::ok)
        .filter_map(|entry| entry.metadata().ok())
        .filter(|metadata| metadata.is_file())
        .map(|metadata| metadata.len())
        .sum()
}

#[tauri::command]
pub async fn disk_space(app: AppHandle) -> Result<DiskSpace, String> {
    let path = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || volume_space(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn disk_usage(app: AppHandle) -> Result<DiskUsage, String> {
    let path = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut parts: Vec<DiskUsagePart> = match std::fs::read_dir(&path) {
            Ok(entries) => entries
                .filter_map(Result::ok)
                .map(|entry| {
                    let entry_path = entry.path();
                    let bytes = if entry_path.is_dir() { folder_size(&entry_path) } else { entry.metadata().map(|m| m.len()).unwrap_or(0) };
                    DiskUsagePart { name: entry.file_name().to_string_lossy().into_owned(), bytes }
                })
                .filter(|part| part.bytes > 0)
                .collect(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(error) => return Err(error.to_string()),
        };
        parts.sort_by(|a, b| b.bytes.cmp(&a.bytes));
        let total_bytes = parts.iter().map(|part| part.bytes).sum();
        Ok(DiskUsage { path: path.to_string_lossy().into_owned(), total_bytes, parts })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn reports_space_for_missing_child_of_existing_folder() {
        let dir = tempfile::tempdir().unwrap();
        let space = volume_space(&dir.path().join("missing/child")).unwrap();
        assert!(space.total_bytes > 0);
        assert!(space.free_bytes <= space.total_bytes);
    }

    #[test]
    fn sums_nested_files() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("a/b")).unwrap();
        std::fs::write(dir.path().join("a/one"), [0u8; 10]).unwrap();
        std::fs::write(dir.path().join("a/b/two"), [0u8; 5]).unwrap();
        assert_eq!(folder_size(dir.path()), 15);
    }
}
