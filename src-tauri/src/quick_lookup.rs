//! Quick web lookups through OpenAI. This never receives note context.
use reqwest::{Client, Url};
use serde::Serialize;
use std::time::Duration;

type Result<T> = std::result::Result<T, String>;

fn credential() -> Result<keyring::Entry> {
    keyring::Entry::new("app.notesdive.openai", "api-key")
        .map_err(|_| "Could not access the system keychain.".into())
}

async fn key() -> Result<Option<String>> {
    tauri::async_runtime::spawn_blocking(|| match credential()?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("Could not read the OpenAI key from the system keychain.".into()),
    })
    .await
    .map_err(|_| "Could not access the system keychain.")?
}

#[tauri::command]
pub async fn quick_lookup_connected() -> Result<bool> {
    Ok(key().await?.is_some())
}

#[tauri::command]
pub async fn quick_lookup_save_key(api_key: String) -> Result<()> {
    let value = api_key.trim().to_owned();
    if value.len() < 16 || value.len() > 512 || !value.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("Enter a valid OpenAI API key.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        credential()?
            .set_password(&value)
            .map_err(|_| "Could not save the OpenAI key in the system keychain.".into())
    })
    .await
    .map_err(|_| "Could not access the system keychain.")?
}

#[tauri::command]
pub async fn quick_lookup_remove_key() -> Result<()> {
    tauri::async_runtime::spawn_blocking(|| match credential()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("Could not remove the OpenAI key from the system keychain.".into()),
    })
    .await
    .map_err(|_| "Could not access the system keychain.")?
}

#[derive(Serialize)]
pub struct Lookup {
    text: String,
    sources: Vec<Source>,
}

#[derive(Serialize)]
struct Source {
    title: String,
    url: String,
}

#[tauri::command]
pub async fn quick_lookup(query: String) -> Result<Lookup> {
    let query = query.trim();
    if query.is_empty() || query.chars().count() > 500 {
        return Err("Enter a search query of up to 500 characters.".into());
    }
    let key = key().await?.ok_or("Save an OpenAI API key first.")?;
    let client = Client::builder()
        .timeout(Duration::from_secs(35))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Could not start the OpenAI connection.")?;
    let mut response = client.post("https://api.openai.com/v1/responses")
        .bearer_auth(key)
        .json(&serde_json::json!({
            "model": "gpt-5.4-mini",
            "store": false,
            "input": query,
            "instructions": "Look up the answer on the web. Reply in the user's language in at most four short plain text sentences. Use verifiable sources and say if they do not establish an answer.",
            "reasoning": { "effort": "none" },
            "max_output_tokens": 400,
            "max_tool_calls": 1,
            "tools": [{ "type": "web_search", "search_context_size": "low" }],
            "tool_choice": "required"
        }))
        .send().await.map_err(|_| "Could not reach OpenAI. Try again later.")?;
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 | 403 => "Check your OpenAI API key and project permissions.".into(),
            429 => "Check your OpenAI API balance and rate limits.".into(),
            status => format!("OpenAI returned HTTP {status}."),
        });
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "OpenAI's response was interrupted.")? {
        if body.len() + chunk.len() > 256 * 1024 {
            return Err("OpenAI's response was too large.".into());
        }
        body.extend_from_slice(&chunk);
    }
    let data: serde_json::Value = serde_json::from_slice(&body)
        .map_err(|_| "OpenAI returned an unreadable response.")?;
    let mut answer = Lookup { text: String::new(), sources: Vec::new() };
    let output = data["output"].as_array().ok_or("OpenAI returned no answer.")?;
    for item in output.iter().filter(|item| item["type"] == "message") {
        let Some(parts) = item["content"].as_array() else { continue };
        for part in parts.iter().filter(|part| part["type"] == "output_text") {
            if let Some(text) = part["text"].as_str() {
                if !answer.text.is_empty() { answer.text.push('\n'); }
                answer.text.push_str(text);
            }
            let Some(annotations) = part["annotations"].as_array() else { continue };
            for citation in annotations.iter().filter(|citation| citation["type"] == "url_citation") {
                let Some(url) = citation["url"].as_str() else { continue };
                let Ok(parsed) = Url::parse(url) else { continue };
                if !matches!(parsed.scheme(), "http" | "https") || parsed.host().is_none()
                    || !parsed.username().is_empty() || parsed.password().is_some()
                    || answer.sources.iter().any(|source| source.url == parsed.as_str()) {
                    continue;
                }
                let title = citation["title"].as_str().filter(|title| !title.trim().is_empty())
                    .unwrap_or(url);
                answer.sources.push(Source { title: title.into(), url: parsed.into() });
            }
        }
    }
    if answer.text.trim().is_empty() || answer.sources.is_empty() {
        return Err("OpenAI returned no answer with verifiable source links. Try a more specific query.".into());
    }
    Ok(answer)
}
