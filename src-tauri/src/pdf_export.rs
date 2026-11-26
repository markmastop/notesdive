use base64::{engine::general_purpose::STANDARD, Engine};
use std::io::Write;
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub async fn save_pdf(app: tauri::AppHandle, filename: String, data: String) -> Result<Option<String>, String> {
    save_export(app, filename, data, "pdf").await
}

#[tauri::command]
pub async fn save_office_export(app: tauri::AppHandle, filename: String, data: String, extension: String) -> Result<Option<String>, String> {
    let extension = match extension.as_str() {
        "docx" => "docx",
        "pptx" => "pptx",
        _ => return Err("Unsupported Office export format.".into()),
    };
    save_export(app, filename, data, extension).await
}

async fn save_export(app: tauri::AppHandle, filename: String, data: String, extension: &'static str) -> Result<Option<String>, String> {
    let (label, signature): (&str, &[u8]) = match extension {
        "docx" => ("Word document", b"PK\x03\x04"),
        "pptx" => ("PowerPoint presentation", b"PK\x03\x04"),
        _ => ("PDF document", b"%PDF-"),
    };
    let format = extension.to_uppercase();
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = STANDARD.decode(data).map_err(|e| format!("Invalid {format} data: {e}"))?;
        if !bytes.starts_with(signature) { return Err(format!("Invalid {format} file.")); }
        let Some(selected) = app.dialog().file().set_title(format!("Save {format}"))
            .set_file_name(filename).add_filter(label, &[extension]).blocking_save_file() else {
            return Ok(None);
        };
        let mut path = selected.into_path().map_err(|e| e.to_string())?;
        if !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case(extension)) {
            path.set_extension(extension);
        }
        let parent = path.parent().ok_or("Invalid destination folder.")?;
        let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|e| format!("Could not save {format}: {e}"))?;
        temp.write_all(&bytes).map_err(|e| format!("Could not write {format}: {e}"))?;
        temp.as_file().sync_all().map_err(|e| e.to_string())?;
        temp.persist(&path).map_err(|e| format!("Could not save {format}: {e}"))?;
        Ok(Some(path.to_string_lossy().into_owned()))
    }).await.map_err(|e| e.to_string())?
}
