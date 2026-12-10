use std::path::PathBuf;
use tauri::Manager;

mod export;

/// Writes a diagnostics payload (adapter, codec probes, render stats) next to the
/// OS temp directory so a spike run can be verified from the outside.
#[tauri::command]
fn save_report(contents: String) -> Result<String, String> {
    let path: PathBuf = std::env::temp_dir().join("qovr-spike-report.json");
    std::fs::write(&path, contents).map_err(|error| error.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
fn save_project(path: String, contents: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    std::fs::write(&target, contents).map_err(|error| error.to_string())
}

#[tauri::command]
fn load_project(path: String) -> Result<String, String> {
    std::fs::read_to_string(path).map_err(|error| error.to_string())
}

#[tauri::command]
fn path_exists(path: String) -> bool {
    PathBuf::from(path).exists()
}

#[tauri::command]
fn file_size(path: String) -> Result<u64, String> {
    std::fs::metadata(path)
        .map(|meta| meta.len())
        .map_err(|error| error.to_string())
}

fn autosave_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("autosave");
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir.join("current.qovr"))
}

#[tauri::command]
fn read_autosave(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let path = autosave_path(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    std::fs::read_to_string(path)
        .map(Some)
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn write_autosave(app: tauri::AppHandle, contents: String) -> Result<String, String> {
    let path = autosave_path(&app)?;
    let temp = path.with_extension("qovr.tmp");
    std::fs::write(&temp, contents).map_err(|error| error.to_string())?;
    std::fs::rename(&temp, &path).map_err(|error| error.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
fn clear_autosave(app: tauri::AppHandle) -> Result<(), String> {
    let path = autosave_path(&app)?;
    if path.exists() {
        std::fs::remove_file(path).map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            save_report,
            save_project,
            load_project,
            path_exists,
            file_size,
            read_autosave,
            write_autosave,
            clear_autosave,
            export::probe_ffmpeg,
            export::export_video,
            export::cancel_export
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
