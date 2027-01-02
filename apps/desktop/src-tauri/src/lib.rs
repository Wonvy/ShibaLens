use std::sync::{Arc, Mutex};
#[cfg(target_os = "macos")]
use tauri::Emitter;
use tauri::Manager;

mod logs;
mod share;
mod thumbnails;

/// 启动参数里带的文件（Windows / Linux 双击关联文件时）以及 macOS 「打开方式」传进来的文件，
/// 先存起来，等前端准备好后来取。
struct PendingFiles(Mutex<Vec<String>>);

#[tauri::command]
fn take_pending_files(state: tauri::State<PendingFiles>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().unwrap())
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://"))
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("Only valid http(s) URLs are supported".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", trimmed])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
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
        .manage(share::Share::new())
        .invoke_handler(tauri::generate_handler![
            take_pending_files,
            open_external_url,
            share::share_info,
            share::share_start,
            share::share_stop,
            share::share_tunnel,
            share::share_model,
            share::share_hello,
            share::share_presence,
            share::share_sync_state,
            share::share_sync_send,
            share::share_access,
            share::share_activity,
            thumbnails::inspect_thumbnails,
            thumbnails::reveal_in_folder,
            logs::log_dir,
            logs::log_write,
        ])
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
            // 程序退出：共享服务随进程结束，外网隧道（cloudflared 子进程）要手动关掉
            if let tauri::RunEvent::Exit = &event {
                if let Some(share) = app.try_state::<Arc<share::Share>>() {
                    share.stop_tunnel();
                }
            }
            let _ = (app, event);
        });
}
