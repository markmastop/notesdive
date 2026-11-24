use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryUsage {
    used_bytes: u64,
    total_bytes: u64,
}

#[cfg(target_os = "macos")]
fn read_memory() -> Option<MemoryUsage> {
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
    parse_memory(&stats, total)
}

#[cfg(target_os = "macos")]
fn parse_memory(stats: &str, total_bytes: u64) -> Option<MemoryUsage> {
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
    let used_bytes = (used_pages * page_size).min(total_bytes);
    Some(MemoryUsage { used_bytes, total_bytes })
}

#[tauri::command]
pub async fn system_memory() -> Option<MemoryUsage> {
    #[cfg(target_os = "macos")]
    return tauri::async_runtime::spawn_blocking(read_memory).await.ok().flatten();

    #[cfg(not(target_os = "macos"))]
    None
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
        let memory = parse_memory(stats, total).unwrap();
        assert_eq!(memory.used_bytes, 680 * 16_384);
        assert_eq!(memory.total_bytes, total);
        assert!(parse_memory("incomplete", total).is_none());
    }
}
