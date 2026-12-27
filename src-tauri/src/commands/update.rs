//! Check for Updates: reads the newest published release from GitHub when the user asks. Nothing is
//! downloaded or installed here; that needs signed releases.

use std::time::Duration;

use serde::Serialize;

use crate::commands::blocking;
use crate::error::{AppError, AppResult};

const LATEST: &str = "https://api.github.com/repos/Ronak-25/devlight/releases/latest";
const PAGES: &str = "https://github.com/Ronak-25/devlight/releases/";

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    current: String,
    latest: Option<String>,
    newer: bool,
    url: Option<String>,
}

/// "v1.2.3" as numbers; anything after a `-` or `+` is ignored.
fn numbers(v: &str) -> Option<[u64; 3]> {
    let v = v.trim().trim_start_matches(['v', 'V']);
    let mut parts = v.split(['-', '+']).next()?.split('.');
    let mut out = [0; 3];
    for (i, slot) in out.iter_mut().enumerate() {
        match parts.next() {
            Some(p) => *slot = p.parse().ok()?,
            None if i > 0 => {}
            None => return None,
        }
    }
    parts.next().is_none().then_some(out)
}

fn read(status: u16, body: &str, current: &str) -> AppResult<UpdateInfo> {
    let none = UpdateInfo { current: current.into(), latest: None, newer: false, url: None };
    match status {
        200 => {}
        404 => return Ok(none), // nothing published yet
        403 | 429 => return Err(AppError::Http("GitHub is busy. Try again in a few minutes.".into())),
        s => return Err(AppError::Http(format!("GitHub answered with an error (HTTP {s})."))),
    }
    let json: serde_json::Value = serde_json::from_str(body).map_err(|_| AppError::Http("GitHub's answer could not be read.".into()))?;
    let tag = json["tag_name"].as_str().unwrap_or_default();
    let (Some(new), Some(now)) = (numbers(tag), numbers(current)) else {
        return Ok(none);
    };
    Ok(UpdateInfo {
        latest: Some(tag.trim_start_matches(['v', 'V']).into()),
        newer: new > now,
        // Only ever this project's own release page.
        url: Some(json["html_url"].as_str().filter(|u| u.starts_with(PAGES)).unwrap_or(PAGES).into()),
        ..none
    })
}

#[tauri::command]
pub async fn update_check() -> AppResult<UpdateInfo> {
    blocking(|| {
        use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
        let tls = TlsConfig::builder().provider(TlsProvider::NativeTls).root_certs(RootCerts::PlatformVerifier).build();
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(12)))
            .user_agent("DevLite")
            .tls_config(tls)
            .build()
            .into();
        let mut res = agent.get(LATEST).call().map_err(|e| {
            log::info!("update check: {e}");
            AppError::Http("GitHub could not be reached. Check your internet connection.".into())
        })?;
        let status = res.status().as_u16();
        let body = res.body_mut().with_config().limit(1024 * 1024).read_to_string().unwrap_or_default();
        read(status, &body, env!("CARGO_PKG_VERSION"))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_versions_as_numbers() {
        let at = |tag: &str| read(200, &format!(r#"{{"tag_name":"{tag}","html_url":"{PAGES}tag/{tag}"}}"#), "0.9.0").unwrap();
        assert!(at("v0.10.0").newer);
        assert_eq!(at("v0.10.0").url.unwrap(), format!("{PAGES}tag/v0.10.0"));
        assert!(!at("v0.9.0").newer && !at("0.8.9").newer);
        assert_eq!(at("nightly").latest, None);
    }

    #[test]
    fn no_release_errors_and_foreign_links() {
        assert_eq!(read(404, "", "0.1.0").unwrap().latest, None);
        assert!(read(403, "", "0.1.0").is_err() && read(200, "<html>", "0.1.0").is_err());
        let odd = read(200, r#"{"tag_name":"v2","html_url":"https://example.com/x"}"#, "0.1.0").unwrap();
        assert_eq!(odd.url.as_deref(), Some(PAGES));
    }
}
