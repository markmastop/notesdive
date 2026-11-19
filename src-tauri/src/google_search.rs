//! Explicit Google searches through Serper. This never receives note context.
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use std::time::Duration;

type Result<T> = std::result::Result<T, String>;

fn credential() -> Result<keyring::Entry> {
    keyring::Entry::new("app.notesdive.serper", "api-key")
        .map_err(|_| "Could not access the system keychain.".into())
}

async fn key() -> Result<Option<String>> {
    tauri::async_runtime::spawn_blocking(|| match credential()?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("Could not read the Serper key from the system keychain.".into()),
    })
    .await
    .map_err(|_| "Could not access the system keychain.")?
}

#[tauri::command]
pub async fn google_search_connected() -> Result<bool> {
    Ok(key().await?.is_some())
}

#[tauri::command]
pub async fn google_search_save_key(api_key: String) -> Result<()> {
    let value = api_key.trim().to_owned();
    if value.len() < 16 || value.len() > 512 || !value.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("Enter a valid Serper API key.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        credential()?
            .set_password(&value)
            .map_err(|_| "Could not save the Serper key in the system keychain.".into())
    })
    .await
    .map_err(|_| "Could not access the system keychain.")?
}

#[tauri::command]
pub async fn google_search_remove_key() -> Result<()> {
    tauri::async_runtime::spawn_blocking(|| match credential()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("Could not remove the Serper key from the system keychain.".into()),
    })
    .await
    .map_err(|_| "Could not access the system keychain.")?
}

#[derive(Deserialize, Serialize)]
pub struct SearchResult {
    title: String,
    #[serde(rename(deserialize = "link"))]
    url: String,
    #[serde(default, rename(deserialize = "snippet"))]
    excerpt: String,
}

#[derive(Deserialize)]
struct SearchResponse {
    #[serde(default)]
    organic: Vec<SearchResult>,
}

#[tauri::command]
pub async fn google_search(query: String) -> Result<Vec<SearchResult>> {
    let query = query.trim();
    if query.is_empty() || query.chars().count() > 500 {
        return Err("Enter a search query of up to 500 characters.".into());
    }
    let key = key().await?.ok_or("Save a Serper API key first.")?;
    crate::offline::require_cloud()?;
    let client = Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Could not start the Serper connection.")?;
    let mut response = client
        .post("https://google.serper.dev/search")
        .header("X-API-KEY", key)
        .json(&serde_json::json!({ "q": query, "num": 10 }))
        .send()
        .await
        .map_err(|_| "Could not reach Serper. Try again or open Google in your browser.")?;
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 | 403 => "Serper rejected the API key. Check or replace it in Search settings.".into(),
            402 | 429 => "Check your Serper credits or wait before trying again.".into(),
            status => format!("Serper returned HTTP {status}. Try again or open Google in your browser."),
        });
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "Serper's response was interrupted.")? {
        if body.len() + chunk.len() > 256 * 1024 {
            return Err("Serper's response was too large.".into());
        }
        body.extend_from_slice(&chunk);
    }
    let data: SearchResponse = serde_json::from_slice(&body).map_err(|_| "Serper returned an unreadable response.")?;
    Ok(data.organic.into_iter().filter(|item| {
        item.url.len() <= 2000 && !item.url.chars().any(char::is_control)
            && Url::parse(&item.url).is_ok_and(|url| matches!(url.scheme(), "http" | "https")
                && url.host().is_some() && url.username().is_empty() && url.password().is_none())
    }).take(10).collect())
}
