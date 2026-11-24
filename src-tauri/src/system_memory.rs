use serde::Serialize;
use tauri::State;

#[cfg(target_os = "macos")]
use std::{mem::MaybeUninit, process::Child};

use crate::{local_ai::LocalAiState, transcription::TranscriptionState};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum EngineMemory {
    Idle,
    Unavailable,
    Bytes(u64),
}

#[cfg(target_os = "macos")]
pub(crate) fn engine_memory(child: Option<&Child>) -> EngineMemory {
    let Some(child) = child else { return EngineMemory::Idle };
    let mut usage = MaybeUninit::<libc::rusage_info_v2>::uninit();
    // libproc writes a rusage_info_v2 into the caller's buffer for RUSAGE_INFO_V2.
    let result = unsafe {
        libc::proc_pid_rusage(child.id() as libc::c_int, libc::RUSAGE_INFO_V2, usage.as_mut_ptr().cast())
    };
    if result != 0 {
        return EngineMemory::Unavailable;
    }
    let usage = unsafe { usage.assume_init() };
    if usage.ri_proc_exit_abstime > 0 { EngineMemory::Idle }
    else { EngineMemory::Bytes(usage.ri_phys_footprint) }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryUsage {
    used_bytes: u64,
    total_bytes: u64,
    qwen: EngineMemory,
    whisper: EngineMemory,
}

#[cfg(target_os = "macos")]
fn read_memory(qwen: EngineMemory, whisper: EngineMemory) -> Option<MemoryUsage> {
    use std::{process::Command, sync::OnceLock};

    fn output(program: &str, args: &[&str]) -> Option<String> {
        let result = Command::new(program).args(args).env("LC_ALL", "C").output().ok()?;
        if !result.status.success() {
            return None;
        }
        String::from_utf8(result.stdout).ok()
    }

    static TOTAL_BYTES: OnceLock<u64> = OnceLock::new();
    let total = if let Some(&total) = TOTAL_BYTES.get() {
        total
    } else {
        let total = output("/usr/sbin/sysctl", &["-n", "hw.memsize"])?.trim().parse().ok()?;
        if total == 0 {
            return None;
        }
        let _ = TOTAL_BYTES.set(total);
        total
    };
    let stats = output("/usr/bin/vm_stat", &[])?;
    let used_bytes = parse_used_bytes(&stats, total)?;
    Some(MemoryUsage { used_bytes, total_bytes: total, qwen, whisper })
}

#[cfg(target_os = "macos")]
fn parse_used_bytes(stats: &str, total_bytes: u64) -> Option<u64> {
    let page_size: u64 = stats.lines().next()?.split_once("page size of ")?
        .1.split_whitespace().next()?.parse().ok()?;
    let pages = |label: &str| -> Option<u64> {
        let line = stats.lines().find_map(|line| line.strip_prefix(label))?;
        line.trim().trim_end_matches('.').parse().ok()
    };
    // Approximate Activity Monitor's Memory Used from anonymous, wired and
    // compressed pages. Reclaimable file cache and purgeable pages are excluded.
    let used_pages = pages("Anonymous pages:")?.saturating_sub(pages("Pages purgeable:")?)
        + pages("Pages wired down:")?
        + pages("Pages occupied by compressor:")?;
    Some((used_pages * page_size).min(total_bytes))
}

#[tauri::command]
pub async fn system_memory(qwen: State<'_, LocalAiState>, whisper: State<'_, TranscriptionState>) -> Result<Option<MemoryUsage>, String> {
    #[cfg(target_os = "macos")]
    {
        let qwen = qwen.memory_usage();
        let whisper = whisper.memory_usage();
        tauri::async_runtime::spawn_blocking(move || read_memory(qwen, whisper)).await.map_err(|error| error.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (qwen, whisper);
        Ok(None)
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn counts_used_pages_without_file_cache_or_purgeable_memory() {
        let stats = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\n\
            Anonymous pages: 400.\n\
            Pages purgeable: 20.\n\
            File-backed pages: 250.\n\
            Pages wired down: 100.\n\
            Pages occupied by compressor: 200.";
        let total = 1_000 * 16_384;
        assert_eq!(parse_used_bytes(stats, total), Some(680 * 16_384));
        assert!(parse_used_bytes("incomplete", total).is_none());
    }

    #[test]
    fn reads_the_memory_of_a_running_child() {
        let mut child = std::process::Command::new("/bin/sleep").arg("5").spawn().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(50));
        let usage = engine_memory(Some(&child));
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(matches!(usage, EngineMemory::Bytes(bytes) if bytes > 0));
        assert!(matches!(engine_memory(None), EngineMemory::Idle));
    }
}
