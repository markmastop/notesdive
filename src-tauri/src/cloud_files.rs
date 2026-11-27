use std::io;

// Background scans only need local content. Keep the default macOS behavior
// for files users open explicitly, so the provider can download them on demand.
pub fn without_cloud_downloads<T>(action: impl FnOnce() -> T) -> T {
    #[cfg(target_os = "macos")]
    let _policy = macos::LocalReads::enter();
    action()
}

pub fn read_error(error: io::Error) -> String {
    #[cfg(target_os = "macos")]
    if error.raw_os_error() == Some(macos::EDEADLK) {
        return CLOUD_ONLY.into();
    }
    error.to_string()
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_int;

    // Darwin sys/resource.h and sys/errno.h. See Apple's technote TN3150.
    const MATERIALIZE_DATALESS_FILES: c_int = 3;
    const THREAD: c_int = 1;
    const OFF: c_int = 1;
    pub const EDEADLK: c_int = 11;

    unsafe extern "C" {
        fn getiopolicy_np(kind: c_int, scope: c_int) -> c_int;
        fn setiopolicy_np(kind: c_int, scope: c_int, policy: c_int) -> c_int;
    }

    pub(super) struct LocalReads(c_int);

    impl LocalReads {
        pub(super) fn enter() -> Option<Self> {
            // The calls affect this OS thread only. The guard covers synchronous
            // work and restores the policy before returning the thread to Tokio.
            unsafe {
                let previous = getiopolicy_np(MATERIALIZE_DATALESS_FILES, THREAD);
                if previous < 0 || setiopolicy_np(MATERIALIZE_DATALESS_FILES, THREAD, OFF) != 0 {
                    return None;
                }
                Some(Self(previous))
            }
        }
    }

    impl Drop for LocalReads {
        fn drop(&mut self) {
            // `self.0` was read from the same thread on entry.
            unsafe { setiopolicy_np(MATERIALIZE_DATALESS_FILES, THREAD, self.0) };
        }
    }
}

pub const CLOUD_ONLY: &str = "This file is stored in the cloud. Download it in Finder to include its contents.";

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadReport {
    downloaded: usize,
    failed: Vec<String>,
}

/// Downloads cloud-only Markdown notes the user chose, by reading them with the default
/// macOS policy so iCloud Drive or OneDrive materializes them. Paths stay inside the linked folder.
#[tauri::command]
pub async fn download_cloud_files(app: tauri::AppHandle, folder: String, paths: Vec<String>) -> Result<DownloadReport, String> {
    if paths.len() > 1000 { return Err("Choose at most 1000 files at a time.".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        let root = crate::known_root(&app, &folder)?;
        let mut report = DownloadReport { downloaded: 0, failed: vec![] };
        for path in paths {
            match crate::files::read(&root, &path) {
                Ok(_) => report.downloaded += 1,
                Err(error) => report.failed.push(format!("{path}: {error}")),
            }
        }
        Ok(report)
    })
    .await
    .map_err(|e| e.to_string())?
}
