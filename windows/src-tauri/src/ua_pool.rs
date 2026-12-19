//! Desktop User-Agent pool management.
//!
//! Fetches desktop-only UA lists from HyperBeats/User-Agent-List (with jsDelivr fallback),
//! persists `(IP, UA)` so the same desktop UA is consistently used per public IP,
//! and falls back to an up-to-date embedded desktop pool when external sources are blocked.
use rand::seq::SliceRandom;
use std::collections::HashMap;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::task::JoinSet;

use crate::state::PersistedState;

const POOL_NAMES: [&str; 3] = ["desktop", "macos", "linux"];
pub const POOL_TTL_SEC: f64 = 7.0 * 86400.0;

const BUNDLED_UA_POOL: [&str; 20] = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36 Edg/133.0.0.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36 Edg/132.0.0.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:135.0) Gecko/20100101 Firefox/135.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:134.0) Gecko/20100101 Firefox/134.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7_2) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:135.0) Gecko/20100101 Firefox/135.0",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:135.0) Gecko/20100101 Firefox/135.0",
    "Mozilla/5.0 (X11; Linux x86_64; rv:134.0) Gecko/20100101 Firefox/134.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36",
];

fn pool_urls(name: &str) -> [String; 2] {
    [
        format!("https://raw.githubusercontent.com/HyperBeats/User-Agent-List/main/useragents-{name}.txt"),
        format!("https://cdn.jsdelivr.net/gh/HyperBeats/User-Agent-List@main/useragents-{name}.txt"),
    ]
}

pub fn is_valid_desktop_ua(value: &str) -> bool {
    if !(32..=512).contains(&value.len())
        || !value.starts_with("Mozilla/5.0")
        || value.chars().any(char::is_control)
    {
        return false;
    }
    let lower = value.to_ascii_lowercase();
    !lower.contains("mobile")
        && !lower.contains("android")
        && !lower.contains("iphone")
        && !lower.contains("ipad")
}

async fn fetch_one(client: reqwest::Client, name: &'static str) -> Option<(&'static str, Vec<String>)> {
    for url in pool_urls(name) {
        if let Ok(r) = client.get(&url).send().await {
            if r.status().is_success() {
                if let Ok(text) = r.text().await {
                    let lines: Vec<String> = text
                        .lines()
                        .map(|l| l.trim().to_string())
                        .filter(|l| !l.is_empty() && !l.starts_with('#') && is_valid_desktop_ua(l))
                        .collect();
                    if !lines.is_empty() {
                        return Some((name, lines));
                    }
                }
            }
        }
    }
    None
}

pub async fn fetch_all_pools() -> HashMap<String, Vec<String>> {
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
    else {
        return HashMap::new();
    };

    let mut set = JoinSet::new();
    for name in POOL_NAMES {
        let c = client.clone();
        set.spawn(async move { fetch_one(c, name).await });
    }

    let mut out = HashMap::new();
    while let Some(res) = set.join_next().await {
        if let Ok(Some((name, list))) = res {
            out.insert(name.to_string(), list);
        }
    }
    out
}

pub fn is_pool_stale(s: &PersistedState) -> bool {
    if s.ua_pools.is_empty() {
        return true;
    }
    let last = s.ua_pools_updated_at.unwrap_or(0.0);
    (now_secs() - last) > POOL_TTL_SEC
}

pub fn now_secs() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

fn pick_from_pools(pools: &HashMap<String, Vec<String>>) -> Option<String> {
    let flat: Vec<&String> = pools
        .iter()
        .filter(|(k, _)| POOL_NAMES.contains(&k.as_str()))
        .flat_map(|(_, list)| list.iter())
        .filter(|ua| is_valid_desktop_ua(ua))
        .collect();
    if flat.is_empty() {
        return None;
    }
    let mut rng = rand::thread_rng();
    flat.choose(&mut rng).map(|s| (*s).clone())
}

fn pick_bundled() -> String {
    let mut rng = rand::thread_rng();
    BUNDLED_UA_POOL
        .choose(&mut rng)
        .copied()
        .unwrap_or(BUNDLED_UA_POOL[0])
        .to_string()
}

/// Synchronously ensures a valid desktop UA exists before WebView2 window creation.
pub fn ensure_initial_ua(state: &mut PersistedState) -> String {
    if let Some(existing) = state.ua.as_ref().filter(|u| is_valid_desktop_ua(u)) {
        return existing.clone();
    }
    let (ua, source) = match pick_from_pools(&state.ua_pools) {
        Some(u) => (u, "external"),
        None => (pick_bundled(), "bundled"),
    };
    state.ua = Some(ua.clone());
    state.ua_source = Some(source.to_string());
    ua
}

/// Assigns or reuses a desktop UA for the detected public IP.
pub fn get_or_assign_ua(state: &mut PersistedState, current_ip: Option<String>) -> String {
    if let Some(saved_ua) = state.ua.as_ref().filter(|u| is_valid_desktop_ua(u)) {
        match (&current_ip, &state.ip) {
            // Same public IP -> keep consistent UA fingerprint.
            (Some(cur), Some(saved_ip)) if cur == saved_ip => return saved_ua.clone(),
            // IP service unreachable (e.g. ISP whitelist), keep current valid UA.
            (None, _) => return saved_ua.clone(),
            _ => {}
        }
    }

    let (ua, source) = match pick_from_pools(&state.ua_pools) {
        Some(u) => (u, "external"),
        None => (pick_bundled(), "bundled"),
    };

    if current_ip.is_some() {
        state.ip = current_ip;
    }
    state.ua = Some(ua.clone());
    state.ua_source = Some(source.to_string());
    ua
}

/// Forces rotation to a fresh desktop UA (used when user clicks the protection pill).
pub fn rotate_ua(state: &mut PersistedState) -> String {
    let prev = state.ua.clone().unwrap_or_default();
    for _ in 0..5 {
        let (candidate, source) = match pick_from_pools(&state.ua_pools) {
            Some(u) => (u, "external"),
            None => (pick_bundled(), "bundled"),
        };
        if candidate != prev {
            state.ua = Some(candidate.clone());
            state.ua_source = Some(source.to_string());
            return candidate;
        }
    }
    ensure_initial_ua(state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_uas_are_all_valid_desktop() {
        for ua in BUNDLED_UA_POOL {
            assert!(is_valid_desktop_ua(ua), "Invalid bundled UA: {ua}");
        }
        assert!(!is_valid_desktop_ua(
            "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36"
        ));
    }
}
