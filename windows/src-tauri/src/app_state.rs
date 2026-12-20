//! Shared app state — UA rotation, active HTTP client, download cancellation, and Tauri events.
use parking_lot::Mutex;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

use crate::network;
use crate::state::{self, PersistedState};
use crate::ua_pool;

#[derive(Serialize, Clone, Debug)]
pub struct Toast {
    pub title: String,
    pub desc: String,
    pub kind: String, // "info" | "warn" | "err"
}

pub struct Inner {
    pub data: PersistedState,
    pub ip: Option<String>,
    pub ua: String,
    pub ua_source: Option<String>,
    pub ready: bool,
    pub toast: Option<Toast>,
    pub app_handle: Option<AppHandle>,
    pub cached_client: Option<(String, reqwest::Client)>,
}

#[derive(Clone)]
pub struct AppState {
    inner: Arc<Mutex<Inner>>,
    pub cancel_download: Arc<AtomicBool>,
    pub is_downloading: Arc<AtomicBool>,
}

impl AppState {
    pub fn new() -> Self {
        let mut data = state::load();
        let initial_ua = ua_pool::ensure_initial_ua(&mut data);
        let _ = state::save(&data);
        let ua_source = data.ua_source.clone();

        Self {
            inner: Arc::new(Mutex::new(Inner {
                data,
                ip: None,
                ua: initial_ua,
                ua_source,
                ready: false,
                toast: None,
                app_handle: None,
                cached_client: None,
            })),
            cancel_download: Arc::new(AtomicBool::new(false)),
            is_downloading: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn attach_app(&self, handle: AppHandle) {
        self.inner.lock().app_handle = Some(handle);
        self.emit_status();
    }

    pub fn current_ua(&self) -> String {
        self.inner.lock().ua.clone()
    }

    pub fn last_save_dir(&self) -> Option<PathBuf> {
        self.inner
            .lock()
            .data
            .last_save_dir
            .as_ref()
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
    }

    pub fn set_last_save_dir(&self, dir: &std::path::Path) {
        let mut i = self.inner.lock();
        i.data.last_save_dir = Some(dir.to_string_lossy().to_string());
        let _ = state::save(&i.data);
    }

    /// Returns a pooled async `reqwest::Client` configured with the active rotated desktop User-Agent.
    pub fn http_client(&self) -> Result<reqwest::Client, String> {
        let mut i = self.inner.lock();
        let ua = i.ua.clone();
        if let Some((cached_ua, client)) = &i.cached_client {
            if cached_ua == &ua {
                return Ok(client.clone());
            }
        }
        let client = reqwest::Client::builder()
            .user_agent(&ua)
            .timeout(Duration::from_secs(20))
            .connect_timeout(Duration::from_secs(8))
            .tcp_nodelay(true)
            .pool_max_idle_per_host(32)
            .build()
            .map_err(|e| e.to_string())?;
        i.cached_client = Some((ua, client.clone()));
        Ok(client)
    }

    fn emit_status(&self) {
        let (handle, payload) = {
            let i = self.inner.lock();
            (i.app_handle.clone(), Self::status_json(&i))
        };
        if let Some(app) = handle {
            let _ = app.emit("status-changed", payload);
        }
    }

    fn status_json(i: &Inner) -> serde_json::Value {
        serde_json::json!({
            "ip": i.ip,
            "ua": i.ua,
            "ua_source": i.ua_source,
            "ready": i.ready,
            "toast": i.toast,
        })
    }

    fn set_toast(&self, title: &str, desc: &str, kind: &str) {
        {
            let mut i = self.inner.lock();
            i.toast = Some(Toast {
                title: title.into(),
                desc: desc.into(),
                kind: kind.into(),
            });
        }
        self.emit_status();
    }

    fn clear_toast(&self) {
        {
            self.inner.lock().toast = None;
        }
        self.emit_status();
    }

    pub fn get_status(&self) -> serde_json::Value {
        let i = self.inner.lock();
        Self::status_json(&i)
    }

    /// Async boot sequence: check net -> public IP -> refresh UA pools -> assign UA -> emit status.
    pub async fn startup(&self) {
        loop {
            if network::is_internet_alive().await {
                break;
            }
            self.set_toast("У вас нет интернета", "Ожидаем подключение…", "err");
            tokio::time::sleep(Duration::from_secs(4)).await;
        }
        self.clear_toast();

        let boot_ua = self.current_ua();
        let ip = network::get_public_ip(&boot_ua).await;
        {
            let mut i = self.inner.lock();
            i.ip = ip.clone();
        }

        let stale = ua_pool::is_pool_stale(&self.inner.lock().data);
        let mut whitelist_warn = false;
        if stale {
            self.set_toast("Обновляем защиту", "Загружаем актуальные UA-пулы…", "info");
            let pools = ua_pool::fetch_all_pools().await;
            if !pools.is_empty() {
                let mut i = self.inner.lock();
                i.data.ua_pools = pools;
                i.data.ua_pools_updated_at = Some(ua_pool::now_secs());
                let _ = state::save(&i.data);
                drop(i);
                self.clear_toast();
            } else {
                whitelist_warn = self.diagnose_failed_pool_fetch(&boot_ua).await;
            }
        }

        {
            let mut i = self.inner.lock();
            let new_ua = ua_pool::get_or_assign_ua(&mut i.data, ip);
            let _ = state::save(&i.data);
            if i.ua != new_ua {
                i.cached_client = None;
            }
            i.ua = new_ua;
            i.ua_source = i.data.ua_source.clone();
            i.ready = true;
        }
        self.emit_status();

        // Auto-clear transient whitelist warning after 6s so it doesn't stick forever over the map.
        if whitelist_warn {
            let me = self.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(6)).await;
                let should_clear = me
                    .inner
                    .lock()
                    .toast
                    .as_ref()
                    .map(|t| t.kind == "warn")
                    .unwrap_or(false);
                if should_clear {
                    me.clear_toast();
                }
            });
        }
    }

    pub async fn rotate_and_refresh(&self) -> serde_json::Value {
        self.set_toast("Обновляем защиту", "Ротация User-Agent…", "info");
        let stale = ua_pool::is_pool_stale(&self.inner.lock().data);
        if stale {
            let pools = ua_pool::fetch_all_pools().await;
            if !pools.is_empty() {
                let mut i = self.inner.lock();
                i.data.ua_pools = pools;
                i.data.ua_pools_updated_at = Some(ua_pool::now_secs());
            }
        }
        {
            let mut i = self.inner.lock();
            let rotated = ua_pool::rotate_ua(&mut i.data);
            i.ua = rotated;
            i.ua_source = i.data.ua_source.clone();
            i.cached_client = None;
            i.ready = true;
            i.toast = None;
            let _ = state::save(&i.data);
        }
        self.emit_status();
        self.get_status()
    }

    async fn diagnose_failed_pool_fetch(&self, ua: &str) -> bool {
        if network::is_yandex_reachable(ua).await {
            self.set_toast(
                "Белые списки",
                "Внешние списки недоступны — включён встроенный пул защиты.",
                "warn",
            );
            true
        } else {
            self.set_toast("У вас нет интернета", "", "err");
            false
        }
    }

    pub fn try_begin_download(&self) -> bool {
        self.is_downloading
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    }

    pub fn end_download(&self) {
        self.is_downloading.store(false, Ordering::SeqCst);
        self.cancel_download.store(false, Ordering::SeqCst);
    }
}
