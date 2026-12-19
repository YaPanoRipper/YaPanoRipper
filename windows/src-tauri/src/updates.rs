//! Cross-platform async auto-updater (Windows, macOS, Linux) with SHA-256 integrity verification.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{BufWriter, Write},
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
use tauri::{AppHandle, Emitter};

const GITHUB_RELEASE_API: &str =
    "https://api.github.com/repos/yapanoripper/YaPanoRipper/releases/latest";
const LATEST_RELEASE_PAGE: &str = "https://github.com/yapanoripper/YaPanoRipper/releases/latest";
const RELEASE_DOWNLOAD_PREFIX: &str =
    "https://github.com/yapanoripper/YaPanoRipper/releases/download/";

const SETUP_ASSET: &str = "YaPanoRipper-setup.exe";
const MSI_ASSET: &str = "YaPanoRipper.msi";
const PORTABLE_ASSET: &str = "YaPanoRipper-portable.exe";
const MACOS_DMG_ASSET: &str = "YaPanoRipper-macos-universal.dmg";
const LINUX_APPIMAGE_ASSET: &str = "YaPanoRipper-linux-x64.AppImage";
const LINUX_DEB_ASSET: &str = "YaPanoRipper-linux-x64.deb";
const LINUX_RPM_ASSET: &str = "YaPanoRipper-linux-x64.rpm";
const CHECKSUMS_ASSET: &str = "SHA256SUMS.txt";

const ALL_KNOWN_ASSETS: &[&str] = &[
    SETUP_ASSET,
    MSI_ASSET,
    PORTABLE_ASSET,
    MACOS_DMG_ASSET,
    LINUX_APPIMAGE_ASSET,
    LINUX_DEB_ASSET,
    LINUX_RPM_ASSET,
    CHECKSUMS_ASSET,
];

#[derive(Debug)]
struct GithubRelease {
    tag_name: String,
    html_url: String,
    notes: Option<String>,
    published_at: Option<String>,
    assets: Vec<GithubAsset>,
}

#[derive(Debug, Clone)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
    size: Option<u64>,
    sha256: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ApiRelease {
    tag_name: String,
    html_url: String,
    body: Option<String>,
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<ApiAsset>,
}

#[derive(Debug, Deserialize)]
struct ApiAsset {
    name: String,
    browser_download_url: String,
    size: Option<u64>,
    digest: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct UpdateInfo {
    current_version: String,
    latest_version: String,
    has_update: bool,
    mode: String,
    asset_name: String,
    asset_size: Option<u64>,
    release_url: String,
    notes: Option<String>,
    published_at: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct InstallUpdateResult {
    mode: String,
    version: String,
    asset_name: String,
}

#[derive(Serialize, Clone)]
struct UpdateProgressPayload {
    downloaded: u64,
    total: Option<u64>,
    pct: Option<u8>,
}

#[tauri::command]
pub async fn check_app_update() -> Result<UpdateInfo, String> {
    let release = fetch_latest_release().await?;
    let mode = detect_install_mode();
    let asset = release_asset(&release, &mode)?;
    Ok(UpdateInfo {
        current_version: env!("CARGO_PKG_VERSION").to_string(),
        latest_version: release.tag_name.clone(),
        has_update: version_is_newer(&release.tag_name, env!("CARGO_PKG_VERSION")),
        mode,
        asset_name: asset.name.clone(),
        asset_size: asset.size,
        release_url: release.html_url.clone(),
        notes: release.notes,
        published_at: release.published_at,
    })
}

#[tauri::command]
pub async fn install_app_update(app: AppHandle) -> Result<InstallUpdateResult, String> {
    let release = fetch_latest_release().await?;
    if !version_is_newer(&release.tag_name, env!("CARGO_PKG_VERSION")) {
        return Err("Установлена актуальная версия".into());
    }

    let mut mode = detect_install_mode();
    let asset = match release_asset(&release, &mode) {
        Ok(a) => a.clone(),
        Err(_) if mode == "msi" => {
            mode = "setup".into();
            release_asset(&release, &mode)?.clone()
        }
        Err(e) => return Err(e),
    };

    let expected_sha = match asset.sha256.clone() {
        Some(h) => Some(h),
        None => fetch_checksum_from_release(&release, &asset.name).await,
    };

    let update_path = download_and_verify_asset(&app, &asset, expected_sha.as_deref()).await?;
    let should_exit = apply_downloaded_update(&mode, &update_path)?;

    let result = InstallUpdateResult {
        mode,
        version: release.tag_name,
        asset_name: asset.name,
    };

    if should_exit {
        let exit_app = app.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(700)).await;
            exit_app.exit(0);
        });
    }

    Ok(result)
}

fn updater_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .user_agent(concat!("YaPanoRipper-Updater/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())
}

async fn fetch_latest_release() -> Result<GithubRelease, String> {
    let client = updater_client(20)?;

    if let Ok(resp) = client
        .get(GITHUB_RELEASE_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(api) = resp.json::<ApiRelease>().await {
                if is_safe_release_tag(&api.tag_name) {
                    let assets = api
                        .assets
                        .into_iter()
                        .map(|a| GithubAsset {
                            name: a.name,
                            browser_download_url: a.browser_download_url,
                            size: a.size,
                            sha256: parse_sha256_digest(a.digest.as_deref()),
                        })
                        .collect();
                    return Ok(GithubRelease {
                        tag_name: api.tag_name,
                        html_url: api.html_url,
                        notes: api.body,
                        published_at: api.published_at,
                        assets,
                    });
                }
            }
        }
    }

    let response = client
        .head(LATEST_RELEASE_PAGE)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !response.status().is_success() {
        return Err(format!(
            "Проверка обновлений не удалась: HTTP {}",
            response.status()
        ));
    }

    let final_url = response.url().clone();
    let tag = final_url
        .path_segments()
        .and_then(|mut segments| segments.rfind(|s| !s.is_empty()))
        .filter(|tag| is_safe_release_tag(tag))
        .ok_or_else(|| "Не удалось определить тег последнего релиза".to_string())?
        .to_string();

    let assets = ALL_KNOWN_ASSETS
        .iter()
        .map(|name| GithubAsset {
            name: (*name).into(),
            browser_download_url: release_asset_url(&tag, name),
            size: None,
            sha256: None,
        })
        .collect();

    Ok(GithubRelease {
        tag_name: tag,
        html_url: final_url.to_string(),
        notes: None,
        published_at: None,
        assets,
    })
}

fn parse_sha256_digest(digest: Option<&str>) -> Option<String> {
    let d = digest?.trim();
    let hex = d.strip_prefix("sha256:").unwrap_or(d).trim().to_ascii_lowercase();
    if hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(hex)
    } else {
        None
    }
}

async fn fetch_checksum_from_release(release: &GithubRelease, asset_name: &str) -> Option<String> {
    let sums_url = release
        .assets
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case(CHECKSUMS_ASSET))
        .map(|a| a.browser_download_url.clone())
        .unwrap_or_else(|| release_asset_url(&release.tag_name, CHECKSUMS_ASSET));

    if !is_trusted_download_url(&sums_url) {
        return None;
    }

    let client = updater_client(15).ok()?;
    let resp = client.get(&sums_url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let text = resp.text().await.ok()?;
    parse_sha256sums_line(&text, asset_name)
}

fn parse_sha256sums_line(text: &str, asset_name: &str) -> Option<String> {
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let hash = parts.next()?;
        let file = parts.next()?.trim_start_matches('*');
        let file_base = Path::new(file)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(file);
        if file_base.eq_ignore_ascii_case(asset_name) {
            return parse_sha256_digest(Some(hash));
        }
    }
    None
}

fn expected_asset_for_mode(mode: &str) -> &'static str {
    match mode {
        "portable" => PORTABLE_ASSET,
        "msi" => MSI_ASSET,
        "dmg" => MACOS_DMG_ASSET,
        "appimage" => LINUX_APPIMAGE_ASSET,
        "rpm" => LINUX_RPM_ASSET,
        "deb" => LINUX_DEB_ASSET,
        _ => SETUP_ASSET,
    }
}

fn release_asset<'a>(release: &'a GithubRelease, mode: &str) -> Result<&'a GithubAsset, String> {
    let expected = expected_asset_for_mode(mode);
    release
        .assets
        .iter()
        .find(|asset| asset.name.eq_ignore_ascii_case(expected))
        .ok_or_else(|| format!("Файл обновления не найден в релизе: {expected}"))
}

#[cfg(target_os = "windows")]
fn detect_install_mode() -> String {
    let Ok(exe_path) = std::env::current_exe() else {
        return "setup".into();
    };
    let exe_name = exe_path
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();

    if exe_name.contains("portable") {
        return "portable".into();
    }

    if let Some(dir) = exe_path.parent() {
        if dir.join("uninstall.exe").exists() || dir.join("unins000.exe").exists() {
            return "setup".into();
        }

        let dir_lower = dir.to_string_lossy().to_ascii_lowercase();
        let in_system_install_dir = dir_lower.contains("\\program files")
            || dir_lower.contains("\\appdata\\local\\programs\\");

        if in_system_install_dir {
            return "msi".into();
        }
    }

    "portable".into()
}

#[cfg(target_os = "macos")]
fn detect_install_mode() -> String {
    "dmg".into()
}

#[cfg(target_os = "linux")]
fn detect_install_mode() -> String {
    if std::env::var_os("APPIMAGE").is_some() {
        return "appimage".into();
    }
    if Path::new("/etc/redhat-release").exists() || Path::new("/etc/fedora-release").exists() {
        return "rpm".into();
    }
    "deb".into()
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
fn detect_install_mode() -> String {
    "portable".into()
}

fn is_trusted_download_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.starts_with(&RELEASE_DOWNLOAD_PREFIX.to_ascii_lowercase())
}

async fn download_and_verify_asset(
    app: &AppHandle,
    asset: &GithubAsset,
    expected_sha256: Option<&str>,
) -> Result<PathBuf, String> {
    if !is_trusted_download_url(&asset.browser_download_url) {
        return Err("Недоверенный источник файла обновления".into());
    }

    let client = updater_client(180)?;
    let mut response = client
        .get(&asset.browser_download_url)
        .send()
        .await
        .map_err(|e| format!("Ошибка загрузки обновления: {e}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "Ошибка скачивания обновления: HTTP {}",
            response.status()
        ));
    }

    let total = response.content_length().or(asset.size);
    let pid = std::process::id();
    let dir = std::env::temp_dir().join(format!("YaPanoRipper-update-{pid}"));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe_name = Path::new(&asset.name)
        .file_name()
        .ok_or_else(|| "Некорректное имя файла обновления".to_string())?;
    let path = dir.join(safe_name);

    let file = File::create(&path).map_err(|e| e.to_string())?;
    let mut writer = BufWriter::with_capacity(128 * 1024, file);
    let mut hasher = Sha256::new();
    let mut downloaded = 0u64;
    let mut last_pct = 255u8;

    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("Обрыв загрузки обновления: {e}"))?
    {
        hasher.update(&chunk);
        writer.write_all(&chunk).map_err(|e| e.to_string())?;
        downloaded += chunk.len() as u64;
        let pct = total
            .filter(|t| *t > 0)
            .map(|t| ((downloaded.saturating_mul(100)) / t).min(100) as u8);
        if pct != Some(last_pct) {
            if let Some(p) = pct {
                last_pct = p;
            }
            let _ = app.emit(
                "update-progress",
                UpdateProgressPayload {
                    downloaded,
                    total,
                    pct,
                },
            );
        }
    }

    writer.flush().map_err(|e| e.to_string())?;
    drop(writer);

    if let Some(expected) = expected_sha256 {
        let actual_bytes = hasher.finalize();
        let actual_hex: String = actual_bytes.iter().map(|b| format!("{b:02x}")).collect();
        if !actual_hex.eq_ignore_ascii_case(expected) {
            let _ = fs::remove_file(&path);
            return Err("Проверка целостности SHA-256 не пройдена — обновление отменено".into());
        }
    }

    Ok(path)
}

#[cfg(target_os = "windows")]
fn apply_downloaded_update(mode: &str, update_path: &Path) -> Result<bool, String> {
    match mode {
        "portable" => start_portable_replace(update_path)?,
        "msi" => start_msi_installer(update_path)?,
        _ => start_setup_installer(update_path)?,
    }
    Ok(true)
}

#[cfg(target_os = "windows")]
fn start_setup_installer(path: &Path) -> Result<(), String> {
    Command::new(path)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "windows")]
fn start_msi_installer(path: &Path) -> Result<(), String> {
    Command::new("msiexec.exe")
        .arg("/i")
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "windows")]
fn start_portable_replace(update_path: &Path) -> Result<(), String> {
    let current_exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let pid = std::process::id();
    let script_path = update_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("replace-portable.ps1");

    let script = format!(
        "$ErrorActionPreference = 'Stop'\n\
         Wait-Process -Id {pid} -Timeout 15 -ErrorAction SilentlyContinue\n\
         Start-Sleep -Milliseconds 400\n\
         Copy-Item -LiteralPath {src} -Destination {dst} -Force\n\
         Remove-Item -LiteralPath {src} -Force -ErrorAction SilentlyContinue\n\
         Start-Process -FilePath {dst}\n",
        src = ps_literal(update_path),
        dst = ps_literal(&current_exe),
    );

    let mut file = File::create(&script_path).map_err(|e| e.to_string())?;
    file.write_all(script.as_bytes())
        .map_err(|e| e.to_string())?;

    Command::new("powershell")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-File",
        ])
        .arg(&script_path)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "windows")]
fn ps_literal(path: &Path) -> String {
    format!("'{}'", path.display().to_string().replace('\'', "''"))
}

#[cfg(target_os = "macos")]
fn apply_downloaded_update(_mode: &str, update_path: &Path) -> Result<bool, String> {
    let dst = move_to_downloads_if_possible(update_path);
    Command::new("open")
        .arg(&dst)
        .spawn()
        .map(|_| true)
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "linux")]
fn apply_downloaded_update(mode: &str, update_path: &Path) -> Result<bool, String> {
    use std::os::unix::fs::PermissionsExt;

    if mode == "appimage" {
        if let Some(appimage_dst) = std::env::var_os("APPIMAGE").map(PathBuf::from) {
            let _ = fs::set_permissions(update_path, fs::Permissions::from_mode(0o755));
            let tmp_dst = appimage_dst.with_extension("AppImage.new");
            fs::copy(update_path, &tmp_dst).map_err(|e| e.to_string())?;
            let _ = fs::set_permissions(&tmp_dst, fs::Permissions::from_mode(0o755));
            fs::rename(&tmp_dst, &appimage_dst).map_err(|e| e.to_string())?;
            let _ = fs::remove_file(update_path);
            Command::new(&appimage_dst)
                .spawn()
                .map_err(|e| e.to_string())?;
            return Ok(true);
        }
    }

    let dst = move_to_downloads_if_possible(update_path);
    let open_target = dst.parent().unwrap_or(&dst);
    let _ = Command::new("xdg-open").arg(open_target).spawn();
    Ok(false)
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn move_to_downloads_if_possible(src: &Path) -> PathBuf {
    if let (Some(dl_dir), Some(fname)) = (dirs::download_dir(), src.file_name()) {
        let dst = dl_dir.join(fname);
        if fs::copy(src, &dst).is_ok() {
            let _ = fs::remove_file(src);
            return dst;
        }
    }
    src.to_path_buf()
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
fn apply_downloaded_update(_mode: &str, _update_path: &Path) -> Result<bool, String> {
    Err("Автоустановка для этой ОС не поддерживается".into())
}

fn release_asset_url(tag: &str, asset: &str) -> String {
    format!("{RELEASE_DOWNLOAD_PREFIX}{tag}/{asset}")
}

pub fn version_is_newer(latest: &str, current: &str) -> bool {
    match (parse_version(latest), parse_version(current)) {
        (Some(latest), Some(current)) => latest > current,
        _ => false,
    }
}

pub fn parse_version(input: &str) -> Option<(u64, u64, u64)> {
    let clean = input
        .trim()
        .trim_start_matches(['v', 'V'])
        .split(['-', '+'])
        .next()?;
    let mut parts = clean.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next().unwrap_or("0").parse().ok()?;
    let patch = parts.next().unwrap_or("0").parse().ok()?;
    Some((major, minor, patch))
}

fn is_safe_release_tag(tag: &str) -> bool {
    !tag.is_empty()
        && tag.len() <= 64
        && tag
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_tags_accurately() {
        assert!(version_is_newer("v2.1.0", "2.0.0"));
        assert!(version_is_newer("v2.1", "2.0.9"));
        assert!(!version_is_newer("v2.1.0", "2.1.0"));
        assert!(!version_is_newer("v1.9.9", "2.1.0"));
    }

    #[test]
    fn maps_all_platform_modes_to_expected_assets() {
        assert_eq!(expected_asset_for_mode("portable"), PORTABLE_ASSET);
        assert_eq!(expected_asset_for_mode("msi"), MSI_ASSET);
        assert_eq!(expected_asset_for_mode("setup"), SETUP_ASSET);
        assert_eq!(expected_asset_for_mode("dmg"), MACOS_DMG_ASSET);
        assert_eq!(expected_asset_for_mode("appimage"), LINUX_APPIMAGE_ASSET);
        assert_eq!(expected_asset_for_mode("deb"), LINUX_DEB_ASSET);
        assert_eq!(expected_asset_for_mode("rpm"), LINUX_RPM_ASSET);
    }

    #[test]
    fn parses_sha256sums_and_github_digests() {
        let sample = "\
e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  YaPanoRipper-setup.exe
0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef *artifacts/YaPanoRipper-macos-universal.dmg
";
        assert_eq!(
            parse_sha256sums_line(sample, "YaPanoRipper-setup.exe").as_deref(),
            Some("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        );
        assert_eq!(
            parse_sha256sums_line(sample, "YaPanoRipper-macos-universal.dmg").as_deref(),
            Some("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
        );
        assert_eq!(
            parse_sha256_digest(Some(
                "sha256:E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855"
            ))
            .as_deref(),
            Some("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        );
    }

    #[test]
    fn enforces_yapanoripper_download_origin() {
        assert!(is_trusted_download_url(
            "https://github.com/yapanoripper/YaPanoRipper/releases/download/v2.1.0/YaPanoRipper-setup.exe"
        ));
        assert!(!is_trusted_download_url(
            "https://github.com/SkyNeko1/YaPanoRipper/releases/download/v2.1.0/YaPanoRipper-setup.exe"
        ));
        assert!(!is_trusted_download_url("https://evil.example/YaPanoRipper-setup.exe"));
    }
}
