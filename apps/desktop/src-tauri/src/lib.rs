use std::path::PathBuf;

/// Writes a diagnostics payload (adapter, codec probes, render stats) next to the
/// OS temp directory so a spike run can be verified from the outside.
#[tauri::command]
fn save_report(contents: String) -> Result<String, String> {
    let path: PathBuf = std::env::temp_dir().join("cutline-spike-report.json");
    std::fs::write(&path, contents).map_err(|error| error.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![save_report])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
