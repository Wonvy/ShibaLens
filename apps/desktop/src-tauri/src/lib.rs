use std::sync::Mutex;
use tauri::{Emitter, Manager};

/// 启动参数里带的文件（Windows / Linux 双击关联文件时）以及 macOS 「打开方式」传进来的文件，
/// 先存起来，等前端准备好后来取。
struct PendingFiles(Mutex<Vec<String>>);

#[tauri::command]
fn take_pending_files(state: tauri::State<PendingFiles>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().unwrap())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let args: Vec<String> = std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .filter(|a| std::path::Path::new(a).is_file())
        .collect();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(PendingFiles(Mutex::new(args)))
        .invoke_handler(tauri::generate_handler![take_pending_files])
        .build(tauri::generate_context!())
        .expect("error while building ShibaLens")
        .run(|app, event| {
            // macOS：在访达里双击关联文件、拖到程序坞图标上
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                let paths: Vec<String> = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect();
                if let Some(state) = app.try_state::<PendingFiles>() {
                    state.0.lock().unwrap().extend(paths.iter().cloned());
                }
                let _ = app.emit("open-files", paths);
            }
            let _ = (app, event);
        });
}
