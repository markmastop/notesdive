//! Explicit web searches through Tavily, started from the Web tab or ⌘K.
//! Only the typed query is sent; note content is never included. Saving a key is the opt-in,
//! so this works alongside local AI mode, which governs AI providers.
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use std::{sync::Mutex, time::Duration};
use tauri::Manager;

/// Tavily's free plan includes 1,000 credits a month; a basic search uses one.
pub const MONTHLY_FREE: u32 = 1000;
static USAGE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Usage { month: String, count: u32, limit: u32 }

fn current_month() -> String {
    // Days since the Unix epoch to a civil year and month (proleptic Gregorian, UTC).
    let days = (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) / 86_400) as i64;
    month_of(days)
}

fn month_of(days: i64) -> String {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}")
}

fn usage_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("web-search-usage.json"))
}

fn read_usage(app: &tauri::AppHandle) -> Usage {
    let month = current_month();
    let saved: Option<Usage> = usage_path(app).ok().and_then(|path| std::fs::read(path).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok());
    match saved { Some(usage) if usage.month == month => Usage { limit: MONTHLY_FREE, ..usage }, _ => Usage { month, count: 0, limit: MONTHLY_FREE } }
}

fn record_search(app: &tauri::AppHandle) -> Usage {
    let _guard = USAGE_LOCK.lock();
    let mut usage = read_usage(app);
    usage.count = usage.count.saturating_add(1);
    if let Ok(path) = usage_path(app) {
        if let Some(parent) = path.parent() { let _ = std::fs::create_dir_all(parent); }
        if let Ok(bytes) = serde_json::to_vec(&usage) { let _ = std::fs::write(path, bytes); }
    }
    usage
}

#[tauri::command]
pub fn web_search_usage(app: tauri::AppHandle) -> Usage { read_usage(&app) }

type Result<T> = std::result::Result<T, String>;

fn credential() -> Result<keyring::Entry> {
    keyring::Entry::new("app.notesdive.tavily", "api-key").map_err(|_| "Could not access the system keychain.".into())
}

async fn key() -> Result<Option<String>> {
    tauri::async_runtime::spawn_blocking(|| match credential()?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("Could not read the Tavily key from the system keychain.".into()),
    })
    .await
    .map_err(|_| "Could not access the system keychain.")?
}

fn valid_key(value: &str) -> bool {
    (16..=512).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_graphic())
}

#[tauri::command]
pub async fn web_search_connected() -> Result<bool> {
    Ok(key().await?.is_some())
}

#[tauri::command]
pub async fn web_search_save_key(api_key: String) -> Result<()> {
    let value = api_key.trim().to_owned();
    if !valid_key(&value) {
        return Err("Enter a valid Tavily API key (it usually starts with tvly-).".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        credential()?.set_password(&value).map_err(|_| "Could not save the Tavily key in the system keychain.".into())
    })
    .await
    .map_err(|_| "Could not access the system keychain.")?
}

#[tauri::command]
pub async fn web_search_remove_key() -> Result<()> {
    tauri::async_runtime::spawn_blocking(|| match credential()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("Could not remove the Tavily key from the system keychain.".into()),
    })
    .await
    .map_err(|_| "Could not access the system keychain.")?
}

#[derive(Deserialize, Serialize, Debug, PartialEq)]
pub struct WebResult {
    title: String,
    url: String,
    #[serde(default, rename(deserialize = "content"))]
    excerpt: String,
}

#[derive(Deserialize)]
struct TavilyResponse {
    #[serde(default)]
    answer: Option<String>,
    #[serde(default)]
    results: Vec<WebResult>,
}

#[derive(Serialize, Debug)]
pub struct WebSearch {
    answer: Option<String>,
    results: Vec<WebResult>,
    usage: Option<Usage>,
}

fn safe_url(url: &str) -> bool {
    url.len() <= 2000 && !url.chars().any(char::is_control)
        && Url::parse(url).is_ok_and(|url| matches!(url.scheme(), "http" | "https")
            && url.host().is_some() && url.username().is_empty() && url.password().is_none())
}

fn parse(body: &[u8]) -> Result<WebSearch> {
    let data: TavilyResponse = serde_json::from_slice(body).map_err(|_| "Tavily returned an unreadable response.")?;
    let clip = |text: String, limit: usize| if text.chars().count() > limit { text.chars().take(limit).collect::<String>() + "…" } else { text };
    Ok(WebSearch {
        usage: None,
        answer: data.answer.map(|answer| clip(answer.trim().to_owned(), 2000)).filter(|answer| !answer.is_empty()),
        results: data.results.into_iter().filter(|item| safe_url(&item.url))
            .map(|item| WebResult { title: clip(item.title, 300), url: item.url, excerpt: clip(item.excerpt, 600) })
            .take(10).collect(),
    })
}

#[tauri::command]
pub async fn web_search(app: tauri::AppHandle, query: String) -> Result<WebSearch> {
    let query = query.trim();
    if query.is_empty() || query.chars().count() > 400 {
        return Err("Enter a search query of up to 400 characters.".into());
    }
    let key = key().await?.ok_or("Save a Tavily API key first.")?;
    let client = Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Could not start the Tavily connection.")?;
    let mut response = client
        .post("https://api.tavily.com/search")
        .bearer_auth(key)
        .json(&serde_json::json!({ "query": query, "max_results": 8, "search_depth": "basic", "include_answer": true }))
        .send()
        .await
        .map_err(|_| "Could not reach Tavily. Check your connection or open the search in your browser.")?;
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 | 403 => "Tavily rejected the API key. Check or replace it in the Web tab.".into(),
            429 | 432 | 433 => "Tavily's limit was reached. Check your plan or wait before trying again.".into(),
            status => format!("Tavily returned HTTP {status}. Try again or open the search in your browser."),
        });
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "Tavily's response was interrupted.")? {
        if body.len() + chunk.len() > 512 * 1024 {
            return Err("Tavily's response was too large.".into());
        }
        body.extend_from_slice(&chunk);
    }
    let mut result = parse(&body)?;
    result.usage = Some(record_search(&app));
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_safe_web_links_and_trims_long_text() {
        let body = serde_json::json!({
            "answer": "  A short answer.  ",
            "results": [
                { "title": "Good", "url": "https://example.com/a", "content": "x".repeat(700) },
                { "title": "Script", "url": "javascript:alert(1)", "content": "" },
                { "title": "Credentials", "url": "https://user:pass@example.com", "content": "" },
                { "title": "Plain", "url": "http://example.org", "content": "fine" }
            ]
        });
        let parsed = parse(body.to_string().as_bytes()).unwrap();
        assert_eq!(parsed.answer.as_deref(), Some("A short answer."));
        assert_eq!(parsed.results.len(), 2);
        assert_eq!(parsed.results[0].excerpt.chars().count(), 601);
        assert_eq!(parsed.results[1].url, "http://example.org");
    }

    #[test]
    fn counts_per_calendar_month() {
        assert_eq!(month_of(0), "1970-01");
        assert_eq!(month_of(20_784), "2026-11"); // 2026-11-27
        assert_eq!(month_of(20_788), "2026-12"); // 2026-12-01
        assert_eq!(month_of(20_819), "2027-01"); // 2027-01-01
    }

    #[test]
    fn rejects_malformed_keys() {
        assert!(!valid_key("short"));
        assert!(!valid_key("tvly-has a space-0123456789"));
        assert!(valid_key("tvly-0123456789abcdef"));
    }
}
