//! Async network utilities: public IP, internet check, Yandex reachability.
use std::time::Duration;
use tokio::net::TcpStream;

const TIMEOUT: Duration = Duration::from_secs(5);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);

fn client(ua: &str) -> Option<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(TIMEOUT)
        .user_agent(ua)
        .build()
        .ok()
}

async fn can_connect(host: &str) -> bool {
    tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(host))
        .await
        .map(|res| res.is_ok())
        .unwrap_or(false)
}

/// Generic connectivity check with real async TCP handshakes.
pub async fn is_internet_alive() -> bool {
    for host in ["yandex.ru:443", "ya.ru:443", "1.1.1.1:443"] {
        if can_connect(host).await {
            return true;
        }
    }
    false
}

/// Walks ipify / ifconfig.me until one returns a public IP.
pub async fn get_public_ip(ua: &str) -> Option<String> {
    let c = client(ua)?;
    let endpoints = [
        "https://api.ipify.org?format=json",
        "https://api64.ipify.org?format=json",
        "https://ifconfig.me/all.json",
    ];
    for url in endpoints {
        if let Ok(r) = c.get(url).send().await {
            if r.status().is_success() {
                if let Ok(v) = r.json::<serde_json::Value>().await {
                    let ip = v
                        .get("ip")
                        .and_then(|x| x.as_str())
                        .or_else(|| v.get("ip_addr").and_then(|x| x.as_str()));
                    if let Some(ip) = ip {
                        return Some(ip.to_string());
                    }
                }
            }
        }
    }
    None
}

/// HEAD request to yandex.ru — disambiguates "no internet" from "whitelist ISP".
pub async fn is_yandex_reachable(ua: &str) -> bool {
    let Some(c) = client(ua) else {
        return false;
    };
    c.head("https://yandex.ru")
        .send()
        .await
        .map(|r| r.status().is_success() || r.status().is_redirection())
        .unwrap_or(false)
}
