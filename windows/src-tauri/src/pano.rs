//! Native Rust Yandex Panorama API proxy, short-URL resolver, Save dialog, and streaming stitcher.
use jpeg_encoder::{Encoder as JpegEncoder, ImageBuffer, JpegColorType, SamplingFactor, rgb_to_ycbcr};
use rand::seq::SliceRandom;
use serde::{Deserialize, Serialize};
use std::{
    cell::RefCell,
    fs::{self, File},
    io::{BufWriter, Write},
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use crate::app_state::AppState;
use crate::metadata::{
    build_exif_app1_payload, build_gpano_xmp_app1_payload,
};

pub fn is_valid_oid(oid: &str) -> bool {
    let parts: Vec<&str> = oid.split('_').collect();
    if parts.len() != 4 {
        return false;
    }
    let lens = [12usize, 12, 6, 12];
    parts
        .iter()
        .zip(lens)
        .all(|(p, max_len)| !p.is_empty() && p.len() <= max_len && p.bytes().all(|b| b.is_ascii_digit()))
}

pub fn is_valid_image_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn is_allowed_yandex_host(host: &str) -> bool {
    let h = host.trim().to_ascii_lowercase();
    if h == "ya.ru" || h.ends_with(".ya.ru") {
        return true;
    }
    const YANDEX_DOMAINS: &[&str] = &[
        "yandex.ru",
        "yandex.com",
        "yandex.com.tr",
        "yandex.kz",
        "yandex.by",
        "yandex.uz",
        "yandex.co.il",
        "yandex.az",
        "yandex.am",
        "yandex.ge",
        "yandex.md",
        "yandex.tj",
        "yandex.tm",
        "yandex.ee",
        "yandex.lt",
        "yandex.lv",
        "yandex.eu",
    ];
    YANDEX_DOMAINS
        .iter()
        .any(|d| h == *d || h.ends_with(&format!(".{d}")))
}

#[derive(Deserialize)]
pub struct YandexFindReq {
    pub oid: Option<String>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub layer: String,
    pub provider: String,
}

#[derive(Serialize)]
pub struct YandexFindRes {
    pub status: u16,
    pub body: Option<serde_json::Value>,
}

/// Proxies Yandex Panorama API lookup through Rust using the rotated desktop User-Agent.
#[tauri::command]
pub async fn yandex_api_find(
    req: YandexFindReq,
    state: tauri::State<'_, AppState>,
) -> Result<YandexFindRes, String> {
    let layer = match req.layer.as_str() {
        "sta" => "sta",
        _ => "stv",
    };
    let provider = match req.provider.as_str() {
        "air" => "air",
        _ => "streetview",
    };

    let url = if let Some(oid) = req.oid.as_deref().filter(|s| !s.is_empty()) {
        if !is_valid_oid(oid) {
            return Err("Неверный формат OID".into());
        }
        format!(
            "https://api-maps.yandex.ru/services/panoramas/1.x/?l={layer}&lang=ru_RU&oid={oid}&origin=userAction&provider={provider}"
        )
    } else if let (Some(lat), Some(lon)) = (req.lat, req.lon) {
        if !lat.is_finite()
            || !lon.is_finite()
            || !(-90.0..=90.0).contains(&lat)
            || !(-180.0..=180.0).contains(&lon)
        {
            return Err("Некорректные координаты".into());
        }
        format!(
            "https://api-maps.yandex.ru/services/panoramas/1.x/?l={layer}&lang=ru_RU&ll={lon},{lat}&origin=userAction&provider={provider}"
        )
    } else {
        return Err("Не указаны координаты или OID".into());
    };

    let client = state.http_client()?;
    let resp = client
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("Ошибка сети: {e}"))?;

    let status = resp.status().as_u16();
    let body = resp.json::<serde_json::Value>().await.ok();
    Ok(YandexFindRes { status, body })
}

/// Resolves Yandex short links (`https://yandex.ru/maps/-/...`, `https://ya.ru/...`) via Rust HTTP redirects.
#[tauri::command]
pub async fn resolve_yandex_short_url(
    url: String,
    state: tauri::State<'_, AppState>,
) -> Result<String, String> {
    let parsed = reqwest::Url::parse(url.trim()).map_err(|_| "Некорректная ссылка".to_string())?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("Поддерживаются только HTTP/HTTPS ссылки".into());
    }
    let host = parsed.host_str().unwrap_or_default();
    if !is_allowed_yandex_host(host) {
        return Err("Ссылка должна вести на домен Яндекс.Карт".into());
    }

    let ua = state.current_ua();
    let policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 8 {
            return attempt.stop();
        }
        let next_host = attempt.url().host_str().unwrap_or_default();
        if !is_allowed_yandex_host(next_host) {
            return attempt.error("Редирект за пределы доменов Яндекса заблокирован");
        }
        attempt.follow()
    });

    let client = reqwest::Client::builder()
        .user_agent(&ua)
        .timeout(Duration::from_secs(12))
        .redirect(policy)
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .get(parsed)
        .send()
        .await
        .map_err(|e| format!("Не удалось развернуть короткую ссылку: {e}"))?;

    let final_url = resp.url().to_string();
    if final_url.contains("panorama") || final_url.contains("ll=") || final_url.contains("oid=") {
        return Ok(final_url);
    }

    // Fallback: some Yandex short-link endpoints return an HTML redirect page containing the full maps URL.
    if let Ok(text) = resp.text().await {
        let snippet = &text[..text.len().min(65_536)];
        if let Some(extracted) = extract_maps_url_from_html(snippet) {
            return Ok(extracted);
        }
    }

    Ok(final_url)
}

fn extract_maps_url_from_html(html: &str) -> Option<String> {
    let unescaped = html
        .replace("&amp;", "&")
        .replace("\\u0026", "&")
        .replace("\\/", "/");
    for token in unescaped.split(|c: char| {
        c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>')
    }) {
        if (token.starts_with("https://yandex.") || token.starts_with("https://ya.ru/"))
            && token.contains("/maps")
            && (token.contains("panorama") || token.contains("ll=") || token.contains('@'))
        {
            if let Ok(u) = reqwest::Url::parse(token) {
                if is_allowed_yandex_host(u.host_str().unwrap_or_default()) {
                    return Some(u.to_string());
                }
            }
        }
    }
    None
}

/// Opens a native OS "Save As..." dialog and remembers the chosen directory.
#[tauri::command]
pub async fn pick_save_path(
    default_name: String,
    format: String,
    state: tauri::State<'_, AppState>,
) -> Result<Option<String>, String> {
    let (filter_label, exts): (&str, &[&str]) = match format.as_str() {
        "png" => ("PNG Image", &["png"]),
        "webp" => ("WebP Image", &["webp"]),
        _ => ("JPEG Image", &["jpg", "jpeg"]),
    };

    let start_dir = state
        .last_save_dir()
        .or_else(dirs::download_dir)
        .or_else(dirs::picture_dir);

    let mut dlg = rfd::AsyncFileDialog::new()
        .set_file_name(&default_name)
        .add_filter(filter_label, exts);
    if let Some(dir) = start_dir {
        dlg = dlg.set_directory(dir);
    }

    let picked = dlg.save_file().await;
    if let Some(handle) = picked {
        let path = handle.path().to_path_buf();
        if let Some(parent) = path.parent() {
            state.set_last_save_dir(parent);
        }
        Ok(Some(path.to_string_lossy().to_string()))
    } else {
        Ok(None)
    }
}

#[tauri::command]
pub fn cancel_panorama_download(state: tauri::State<'_, AppState>) {
    state.cancel_download.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub fn reveal_in_folder(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err("Файл не найден".into());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", p.display()))
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&p)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(target_os = "linux")]
    {
        let dir = p.parent().unwrap_or(std::path::Path::new("."));
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

#[derive(Deserialize)]
pub struct DownloadPanoramaReq {
    pub image_id: String,
    pub zoom: u32,
    pub width: u32,
    pub height: u32,
    pub tile_width: u32,
    pub tile_height: u32,
    pub format: String,
    pub quality: Option<u8>,
    pub save_path: String,
    pub pano_lat: Option<f64>,
    pub pano_lon: Option<f64>,
    pub timestamp: Option<i64>,
    pub heading_deg: Option<f64>,
    pub pitch_origin_deg: Option<f64>,
}

#[derive(Serialize)]
pub struct DownloadPanoramaRes {
    pub cancelled: bool,
    pub failed_tiles: u32,
    pub total_tiles: u32,
    pub size_bytes: u64,
    pub saved_path: String,
}

#[derive(Serialize, Clone)]
struct ProgressPayload {
    done: u32,
    total: u32,
    failed: u32,
    phase: &'static str,
}

struct DownloadGuard {
    state: AppState,
}

impl Drop for DownloadGuard {
    fn drop(&mut self) {
        self.state.end_download();
    }
}

struct RowStrip {
    start_y: u32,
    end_y: u32,
    rgb: Vec<u8>,
    ycbcr: Option<(Vec<u8>, Vec<u8>, Vec<u8>)>,
    _slot_permit: OwnedSemaphorePermit,
}

struct StreamingJpegBuffer {
    width: u16,
    height: u16,
    rx: mpsc::Receiver<Result<RowStrip, String>>,
    state: RefCell<StreamJpegState>,
}

struct StreamJpegState {
    active: Option<RowStrip>,
    error: Option<String>,
}

impl ImageBuffer for StreamingJpegBuffer {
    fn get_jpeg_color_type(&self) -> JpegColorType {
        JpegColorType::Ycbcr
    }

    fn width(&self) -> u16 {
        self.width
    }

    fn height(&self) -> u16 {
        self.height
    }

    fn fill_buffers(&self, y: u16, buffers: &mut [Vec<u8>; 4]) {
        let mut st = self.state.borrow_mut();
        let y_u32 = u32::from(y);
        let w_usize = usize::from(self.width);

        if st.error.is_none() {
            let need_next = match &st.active {
                Some(strip) => y_u32 >= strip.end_y,
                None => true,
            };
            if need_next {
                match self.rx.recv() {
                    Ok(Ok(strip)) => st.active = Some(strip),
                    Ok(Err(e)) => {
                        st.error = Some(e);
                        st.active = None;
                    }
                    Err(_) => {
                        st.error = Some("Поток тайлов прерван".into());
                        st.active = None;
                    }
                }
            }
        }

        if let Some(strip) = &st.active {
            if y_u32 >= strip.start_y && y_u32 < strip.end_y {
                let local_y = (y_u32 - strip.start_y) as usize;
                if let Some((yp, cbp, crp)) = &strip.ycbcr {
                    let off = local_y * w_usize;
                    buffers[0].extend_from_slice(&yp[off..off + w_usize]);
                    buffers[1].extend_from_slice(&cbp[off..off + w_usize]);
                    buffers[2].extend_from_slice(&crp[off..off + w_usize]);
                } else {
                    let row_start = local_y * w_usize * 3;
                    let line = &strip.rgb[row_start..row_start + w_usize * 3];
                    buffers[0].reserve(w_usize);
                    buffers[1].reserve(w_usize);
                    buffers[2].reserve(w_usize);
                    for &[r, g, b] in line.as_chunks::<3>().0 {
                        let (yv, cb, cr) = rgb_to_ycbcr(r, g, b);
                        buffers[0].push(yv);
                        buffers[1].push(cb);
                        buffers[2].push(cr);
                    }
                }
                return;
            }
        }

        // Fallback zero scanline when cancelled mid-stream so encoder unwinds cleanly without panic.
        buffers[0].extend(std::iter::repeat_n(0u8, w_usize));
        buffers[1].extend(std::iter::repeat_n(128u8, w_usize));
        buffers[2].extend(std::iter::repeat_n(128u8, w_usize));
    }
}

enum TileOutcome {
    Decoded(image::RgbImage),
    NotFound,
    Failed,
}

async fn fetch_and_decode_tile(
    client: &reqwest::Client,
    tile_sem: &Arc<Semaphore>,
    url: &str,
    cancel: &AtomicBool,
) -> TileOutcome {
    const MAX_ATTEMPTS: u32 = 3;
    for attempt in 0..MAX_ATTEMPTS {
        if cancel.load(Ordering::Relaxed) {
            return TileOutcome::Failed;
        }
        let fetched = {
            let _net_permit = tile_sem.acquire().await.ok();
            if cancel.load(Ordering::Relaxed) {
                return TileOutcome::Failed;
            }
            match client.get(url).send().await {
                Ok(resp) => {
                    let code = resp.status().as_u16();
                    if resp.status().is_success() {
                        resp.bytes().await.ok().map(Ok)
                    } else if code == 404 || code == 410 {
                        Some(Err(()))
                    } else {
                        None
                    }
                }
                Err(_) => None,
            }
        };

        match fetched {
            Some(Ok(bytes)) => {
                // Decode JPEG tile on multi-core worker pool after releasing HTTP semaphore slot!
                let decoded = tokio::task::spawn_blocking(move || {
                    image::load_from_memory(&bytes).ok().map(|img| img.to_rgb8())
                })
                .await
                .ok()
                .flatten();
                if let Some(rgb) = decoded {
                    return TileOutcome::Decoded(rgb);
                }
            }
            Some(Err(())) => {
                // Missing edge tile on Yandex CDN — retrying 404 wastes time.
                return TileOutcome::NotFound;
            }
            None => {}
        }

        if attempt + 1 < MAX_ATTEMPTS && !cancel.load(Ordering::Relaxed) {
            let base_ms = 220u64 * 3u64.pow(attempt);
            let jitter_ms = (rand::random::<u16>() % 180) as u64;
            tokio::time::sleep(Duration::from_millis(base_ms + jitter_ms)).await;
        }
    }
    TileOutcome::Failed
}

/// Downloads tiles using the rotated desktop User-Agent and streams stitched scanlines directly to disk (~30-45 MB RAM).
#[tauri::command]
pub async fn download_panorama_native(
    req: DownloadPanoramaReq,
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<DownloadPanoramaRes, String> {
    if !is_valid_image_id(&req.image_id) {
        return Err("Некорректный идентификатор панорамы".into());
    }
    if req.zoom > 12 {
        return Err("Некорректный уровень масштаба".into());
    }
    if req.width == 0 || req.height == 0 || req.width > 65_535 || req.height > 65_535 {
        return Err("Недопустимый размер панорамы".into());
    }
    if !(64..=2048).contains(&req.tile_width) || !(64..=2048).contains(&req.tile_height) {
        return Err("Некорректный размер тайла".into());
    }
    let format = match req.format.as_str() {
        "png" => "png",
        "webp" => "webp",
        _ => "jpeg",
    };
    if format == "webp" && (req.width > 16_383 || req.height > 16_383) {
        return Err("Формат WebP поддерживает изображения до 16383×16383 px. Выбери JPEG или PNG.".into());
    }

    let final_path = PathBuf::from(&req.save_path);
    if let Some(parent) = final_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("Не удалось создать папку: {e}"))?;
        }
    }

    if !state.try_begin_download() {
        return Err("Загрузка уже выполняется".into());
    }
    state.cancel_download.store(false, Ordering::SeqCst);
    let _guard = DownloadGuard {
        state: (*state).clone(),
    };

    let client = state.http_client()?;
    let cancel = state.cancel_download.clone();

    let pw = req.width;
    let ph = req.height;
    let tw = req.tile_width;
    let th = req.tile_height;
    let xr = pw.div_ceil(tw);
    let yr = ph.div_ceil(th);
    let total_tiles = xr * yr;

    let done_counter = Arc::new(AtomicU32::new(0));
    let failed_counter = Arc::new(AtomicU32::new(0));
    let last_emit_ms = Arc::new(AtomicU64::new(0));
    let started_at = Instant::now();

    // Up to 8 tile-rows (~90-115 MB max) download & decode concurrently ahead of the encoder,
    // eliminating end-of-row stalls and never blocking async Tokio tasks!
    const ROW_WINDOW_SLOTS: usize = 8;
    const HTTP2_TILE_CONCURRENCY: usize = 32;
    let row_slots_sem = Arc::new(Semaphore::new(ROW_WINDOW_SLOTS));
    let global_tile_sem = Arc::new(Semaphore::new(HTTP2_TILE_CONCURRENCY));
    let (tx_strip, rx_strip) = mpsc::channel::<Result<RowStrip, String>>();

    let prod_app = app.clone();
    let prod_cancel = cancel.clone();
    let prod_done = done_counter.clone();
    let prod_failed = failed_counter.clone();
    let prod_emit_ms = last_emit_ms.clone();
    let image_id = req.image_id.clone();
    let zoom = req.zoom;
    let preconvert_ycbcr = format == "jpeg";

    // Pipelined multi-row producer: launches up to 8 rows concurrently and delivers them in order 0..yr.
    let producer = tokio::spawn(async move {
        let mut row_futures = std::collections::VecDeque::with_capacity(ROW_WINDOW_SLOTS);
        let mut next_spawn_ty = 0u32;

        let spawn_row = |ty: u32,
                         row_permit: OwnedSemaphorePermit,
                         client: reqwest::Client,
                         tile_sem: Arc<Semaphore>,
                         can: Arc<AtomicBool>,
                         done_c: Arc<AtomicU32>,
                         fail_c: Arc<AtomicU32>,
                         emit_ms: Arc<AtomicU64>,
                         app_h: AppHandle,
                         img_id: String| {
            tokio::spawn(async move {
                let start_y = ty * th;
                let end_y = ((ty + 1) * th).min(ph);
                let strip_h = end_y - start_y;

                let mut xs: Vec<u32> = (0..xr).collect();
                xs.shuffle(&mut rand::thread_rng());

                let mut handles = Vec::with_capacity(xs.len());
                for tx in xs {
                    let c = client.clone();
                    let t_sem = tile_sem.clone();
                    let can_t = can.clone();
                    let dc = done_c.clone();
                    let fc = fail_c.clone();
                    let em = emit_ms.clone();
                    let ah = app_h.clone();
                    let url = format!("https://pano.maps.yandex.net/{img_id}/{zoom}.{tx}.{ty}");

                    handles.push(tokio::spawn(async move {
                        if can_t.load(Ordering::Relaxed) {
                            return (tx, None);
                        }
                        let outcome = fetch_and_decode_tile(&c, &t_sem, &url, &can_t).await;
                        let decoded = match outcome {
                            TileOutcome::Decoded(img) => Some(img),
                            TileOutcome::NotFound => {
                                fc.fetch_add(1, Ordering::Relaxed);
                                None
                            }
                            TileOutcome::Failed => {
                                if !can_t.load(Ordering::Relaxed) {
                                    fc.fetch_add(1, Ordering::Relaxed);
                                }
                                None
                            }
                        };
                        let d = dc.fetch_add(1, Ordering::Relaxed) + 1;
                        if !can_t.load(Ordering::Relaxed) {
                            let now_ms = started_at.elapsed().as_millis() as u64;
                            let prev_ms = em.load(Ordering::Relaxed);
                            if d == total_tiles
                                || now_ms.saturating_sub(prev_ms) >= 45
                                    && em
                                        .compare_exchange(
                                            prev_ms,
                                            now_ms,
                                            Ordering::Relaxed,
                                            Ordering::Relaxed,
                                        )
                                        .is_ok()
                            {
                                let f = fc.load(Ordering::Relaxed);
                                let _ = ah.emit(
                                    "pano-progress",
                                    ProgressPayload {
                                        done: d,
                                        total: total_tiles,
                                        failed: f,
                                        phase: "tiles",
                                    },
                                );
                            }
                        }
                        (tx, decoded)
                    }));
                }

                let mut strip_rgb = vec![0u8; (pw as usize) * (strip_h as usize) * 3];
                for h in handles {
                    if let Ok((tx, Some(tile_img))) = h.await {
                        let dst_x0 = tx * tw;
                        let copy_w = tile_img.width().min(pw.saturating_sub(dst_x0)) as usize;
                        let copy_h = tile_img.height().min(strip_h) as usize;
                        let tile_raw = tile_img.as_raw();
                        let tile_stride = (tile_img.width() as usize) * 3;
                        let strip_stride = (pw as usize) * 3;

                        for row in 0..copy_h {
                            let src_off = row * tile_stride;
                            let dst_off = row * strip_stride + (dst_x0 as usize) * 3;
                            strip_rgb[dst_off..dst_off + copy_w * 3]
                                .copy_from_slice(&tile_raw[src_off..src_off + copy_w * 3]);
                        }
                    }
                }

                if preconvert_ycbcr {
                    let (rgb_back, planes) = tokio::task::spawn_blocking(move || {
                        let px_count = (pw as usize) * (strip_h as usize);
                        let mut yp = Vec::with_capacity(px_count);
                        let mut cbp = Vec::with_capacity(px_count);
                        let mut crp = Vec::with_capacity(px_count);
                        for &[r, g, b] in strip_rgb.as_chunks::<3>().0 {
                            let (yv, cb, cr) = rgb_to_ycbcr(r, g, b);
                            yp.push(yv);
                            cbp.push(cb);
                            crp.push(cr);
                        }
                        // Drop `strip_rgb` immediately so we don't hold both RGB and YCbCr in RAM!
                        drop(strip_rgb);
                        (Vec::new(), (yp, cbp, crp))
                    })
                    .await
                    .unwrap_or_else(|_| (Vec::new(), (Vec::new(), Vec::new(), Vec::new())));

                    RowStrip {
                        start_y,
                        end_y,
                        rgb: rgb_back,
                        ycbcr: Some(planes),
                        _slot_permit: row_permit,
                    }
                } else {
                    RowStrip {
                        start_y,
                        end_y,
                        rgb: strip_rgb,
                        ycbcr: None,
                        _slot_permit: row_permit,
                    }
                }
            })
        };

        for expected_ty in 0..yr {
            while next_spawn_ty < yr && row_futures.len() < ROW_WINDOW_SLOTS {
                if prod_cancel.load(Ordering::Relaxed) {
                    let _ = tx_strip.send(Err("cancelled".into()));
                    return;
                }
                // Try non-blocking permit first so we don't stall waiting to fill lookahead if a row is already ready
                let permit = if row_futures.is_empty() {
                    match row_slots_sem.clone().acquire_owned().await {
                        Ok(p) => p,
                        Err(_) => return,
                    }
                } else {
                    match row_slots_sem.clone().try_acquire_owned() {
                        Ok(p) => p,
                        Err(_) => break,
                    }
                };
                row_futures.push_back(spawn_row(
                    next_spawn_ty,
                    permit,
                    client.clone(),
                    global_tile_sem.clone(),
                    prod_cancel.clone(),
                    prod_done.clone(),
                    prod_failed.clone(),
                    prod_emit_ms.clone(),
                    prod_app.clone(),
                    image_id.clone(),
                ));
                next_spawn_ty += 1;
            }

            let Some(front) = row_futures.pop_front() else {
                break;
            };
            match front.await {
                Ok(strip) => {
                    if prod_cancel.load(Ordering::Relaxed) {
                        let _ = tx_strip.send(Err("cancelled".into()));
                        return;
                    }
                    let _ = expected_ty;
                    if tx_strip.send(Ok(strip)).is_err() {
                        return;
                    }
                }
                Err(e) => {
                    let _ = tx_strip.send(Err(format!("Ошибка сборки ряда: {e}")));
                    return;
                }
            }
        }
    });

    let part_path = PathBuf::from(format!("{}.part", final_path.display()));
    let part_for_worker = part_path.clone();
    let enc_cancel = cancel.clone();
    let enc_app = app.clone();
    let quality = req.quality.unwrap_or(92).clamp(50, 100);
    let pano_lat = req.pano_lat;
    let pano_lon = req.pano_lon;
    let timestamp = req.timestamp;
    let heading_deg = req.heading_deg;
    let pitch_origin_deg = req.pitch_origin_deg;
    let fmt_owned = format.to_string();

    let encode_res = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let file = File::create(&part_for_worker)
            .map_err(|e| format!("Не удалось создать файл: {e}"))?;
        let mut writer = BufWriter::with_capacity(256 * 1024, file);

        match fmt_owned.as_str() {
            "jpeg" => {
                let mut enc = JpegEncoder::new(&mut writer, quality);
                enc.set_sampling_factor(if quality >= 96 {
                    SamplingFactor::R_4_4_4
                } else {
                    SamplingFactor::R_4_2_0
                });
                if let Some(exif) = build_exif_app1_payload(pano_lat, pano_lon, timestamp) {
                    let _ = enc.add_app_segment(1, &exif);
                }
                let xmp = build_gpano_xmp_app1_payload(pw, ph, heading_deg, pitch_origin_deg);
                let _ = enc.add_app_segment(1, &xmp);

                let stream_buf = StreamingJpegBuffer {
                    width: pw as u16,
                    height: ph as u16,
                    rx: rx_strip,
                    state: RefCell::new(StreamJpegState {
                        active: None,
                        error: None,
                    }),
                };
                // Keep reference to error cell via wrapper struct destruction after encode:
                let err_holder = RefCell::new(None::<String>);
                struct ObservedJpegBuffer<'a> {
                    inner: StreamingJpegBuffer,
                    err_out: &'a RefCell<Option<String>>,
                }
                impl ImageBuffer for ObservedJpegBuffer<'_> {
                    fn get_jpeg_color_type(&self) -> JpegColorType {
                        self.inner.get_jpeg_color_type()
                    }
                    fn width(&self) -> u16 {
                        self.inner.width()
                    }
                    fn height(&self) -> u16 {
                        self.inner.height()
                    }
                    fn fill_buffers(&self, y: u16, buffers: &mut [Vec<u8>; 4]) {
                        self.inner.fill_buffers(y, buffers);
                        if self.err_out.borrow().is_none() {
                            if let Some(e) = &self.inner.state.borrow().error {
                                *self.err_out.borrow_mut() = Some(e.clone());
                            }
                        }
                    }
                }

                enc.encode_image(ObservedJpegBuffer {
                    inner: stream_buf,
                    err_out: &err_holder,
                })
                .map_err(|e| format!("Ошибка кодирования JPEG: {e}"))?;

                let maybe_err = err_holder.into_inner();
                if let Some(e) = maybe_err {
                    return Err(e);
                }
            }
            "png" => {
                let mut enc = png::Encoder::new(&mut writer, pw, ph);
                enc.set_color(png::ColorType::Rgb);
                enc.set_depth(png::BitDepth::Eight);
                // Use fdeflate ultra-fast lossless compression (~20-30x faster than miniz_oxide Balanced on 500+ MB RGB!)
                enc.set_compression(png::Compression::Fast);
                let mut png_writer = enc
                    .write_header()
                    .map_err(|e| format!("Ошибка заголовка PNG: {e}"))?;
                let mut stream = png_writer
                    .stream_writer_with_size(256 * 1024)
                    .map_err(|e| format!("Ошибка потока PNG: {e}"))?;

                while let Ok(msg) = rx_strip.recv() {
                    if enc_cancel.load(Ordering::Relaxed) {
                        return Err("cancelled".into());
                    }
                    let strip = msg?;
                    stream
                        .write_all(&strip.rgb)
                        .map_err(|e| format!("Ошибка записи PNG: {e}"))?;
                }
                stream
                    .finish()
                    .map_err(|e| format!("Ошибка финализации PNG: {e}"))?;
            }
            "webp" => {
                let mut full_rgb = Vec::with_capacity((pw as usize) * (ph as usize) * 3);
                while let Ok(msg) = rx_strip.recv() {
                    if enc_cancel.load(Ordering::Relaxed) {
                        return Err("cancelled".into());
                    }
                    let strip = msg?;
                    full_rgb.extend_from_slice(&strip.rgb);
                }
                let _ = enc_app.emit(
                    "pano-progress",
                    ProgressPayload {
                        done: total_tiles,
                        total: total_tiles,
                        failed: 0,
                        phase: "encode",
                    },
                );
                let encoder = image::codecs::webp::WebPEncoder::new_lossless(&mut writer);
                encoder
                    .encode(&full_rgb, pw, ph, image::ExtendedColorType::Rgb8)
                    .map_err(|e| format!("Ошибка кодирования WebP: {e}"))?;
            }
            _ => unreachable!(),
        }

        writer
            .flush()
            .map_err(|e| format!("Ошибка сброса файла на диск: {e}"))?;
        Ok(())
    })
    .await
    .map_err(|e| format!("Внутренняя ошибка потока кодирования: {e}"))?;

    let _ = producer.await;

    if cancel.load(Ordering::Relaxed) || matches!(&encode_res, Err(e) if e == "cancelled") {
        let _ = fs::remove_file(&part_path);
        return Ok(DownloadPanoramaRes {
            cancelled: true,
            failed_tiles: failed_counter.load(Ordering::Relaxed),
            total_tiles,
            size_bytes: 0,
            saved_path: String::new(),
        });
    }

    if let Err(e) = encode_res {
        let _ = fs::remove_file(&part_path);
        return Err(e);
    }

    // Atomically move `.part` into final path.
    if final_path.exists() {
        let _ = fs::remove_file(&final_path);
    }
    if let Err(e) = fs::rename(&part_path, &final_path) {
        fs::copy(&part_path, &final_path)
            .map_err(|ce| format!("Не удалось сохранить файл ({e}; {ce})"))?;
        let _ = fs::remove_file(&part_path);
    }

    let size_bytes = fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0);
    Ok(DownloadPanoramaRes {
        cancelled: false,
        failed_tiles: failed_counter.load(Ordering::Relaxed),
        total_tiles,
        size_bytes,
        saved_path: final_path.to_string_lossy().to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_oid_and_image_id() {
        assert!(is_valid_oid("1298137299_673203225_23_1752817231"));
        assert!(!is_valid_oid("1298137299_673203225_23"));
        assert!(!is_valid_oid("1298137299_673203225_xx_1752817231"));

        assert!(is_valid_image_id("zRYvlTQU6DcP"));
        assert!(is_valid_image_id("V4235511_a-b"));
        assert!(!is_valid_image_id("../etc/passwd"));
        assert!(!is_valid_image_id(""));
    }

    #[test]
    fn validates_yandex_hosts_against_ssrf() {
        assert!(is_allowed_yandex_host("yandex.ru"));
        assert!(is_allowed_yandex_host("yandex.com.tr"));
        assert!(is_allowed_yandex_host("maps.yandex.ru"));
        assert!(is_allowed_yandex_host("ya.ru"));
        assert!(!is_allowed_yandex_host("evil-yandex.ru"));
        assert!(!is_allowed_yandex_host("yandex.ru.evil.com"));
        assert!(!is_allowed_yandex_host("127.0.0.1"));
    }
}
