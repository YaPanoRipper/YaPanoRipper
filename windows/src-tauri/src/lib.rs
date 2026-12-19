//! Tauri entry point + command handlers.
mod app_state;
mod metadata;
mod network;
mod pano;
mod state;
mod ua_pool;
mod updates;

use app_state::AppState;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

const GITHUB_REPO_URL: &str = "https://github.com/yapanoripper/YaPanoRipper";

#[tauri::command]
fn get_status(state: tauri::State<'_, AppState>) -> serde_json::Value {
    state.get_status()
}

#[tauri::command]
async fn rotate_protection(state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    Ok(state.rotate_and_refresh().await)
}

/// Opens the project's GitHub repository in the user's default OS browser.
#[tauri::command]
fn open_github() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let res = std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", GITHUB_REPO_URL])
        .spawn();
    #[cfg(target_os = "linux")]
    let res = std::process::Command::new("xdg-open")
        .arg(GITHUB_REPO_URL)
        .spawn();
    #[cfg(target_os = "macos")]
    let res = std::process::Command::new("open")
        .arg(GITHUB_REPO_URL)
        .spawn();
    res.map(|_| ()).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app_state = AppState::new();
    let initial_ua = app_state.current_ua();

    tauri::Builder::default()
        .manage(app_state.clone())
        .invoke_handler(tauri::generate_handler![
            get_status,
            rotate_protection,
            open_github,
            pano::yandex_api_find,
            pano::resolve_yandex_short_url,
            pano::pick_save_path,
            pano::download_panorama_native,
            pano::cancel_panorama_download,
            pano::reveal_in_folder,
            updates::check_app_update,
            updates::install_app_update
        ])
        .setup(move |app| {
            app_state.attach_app(app.handle().clone());

            // Create main window programmatically so WebView2 itself also uses the rotated desktop User-Agent!
            if app.get_webview_window("main").is_none() {
                let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("YaPanoRipper Desktop")
                    .inner_size(1280.0, 800.0)
                    .min_inner_size(880.0, 560.0)
                    .resizable(true)
                    .maximizable(true)
                    .decorations(true)
                    .user_agent(&initial_ua)
                    .build()?;
                let _ = win.maximize();
            } else if let Some(win) = app.get_webview_window("main") {
                let _ = win.maximize();
            }

            let st = app_state.clone();
            tauri::async_runtime::spawn(async move {
                st.startup().await;
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
