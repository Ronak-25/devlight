//! Updates: reads the newest published release from GitHub, when the user asks and (unless turned
//! off in Settings) by itself every few hours. It is downloaded and installed only when the user
//! says so (`selfupdate`).

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::ipc::Channel;

use crate::commands::blocking;
use crate::error::{AppError, AppResult};
use crate::selfupdate;

const LATEST: &str = "https://api.github.com/repos/Ronak-25/devlight/releases/latest";
const PAGES: &str = "https://github.com/Ronak-25/devlight/releases/";

/// How long an answer serves the checks DevLite makes by itself, and how long a failed one waits.
const FRESH: Duration = Duration::from_secs(6 * 60 * 60);
const RETRY: Duration = Duration::from_secs(30 * 60);

/// The last check, for every project tab and window. `None`: it failed.
static LAST: Mutex<Option<(Instant, Option<UpdateInfo>)>> = Mutex::new(None);

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    current: String,
    latest: Option<String>,
    newer: bool,
    url: Option<String>,
    /// The installer for this computer, when the release has one.
    download: Option<String>,
    /// DevLite can install it by itself.
    installs: bool,
    /// What the installer must add up to, as GitHub gives it.
    #[serde(skip)]
    sha256: Option<String>,
}

impl UpdateInfo {
    fn none(current: &str) -> Self {
        Self { current: current.into(), latest: None, newer: false, url: None, download: None, installs: false, sha256: None }
    }
}

/// The release's `.dmg` for this kind of Mac. Elsewhere the release page has the files.
fn installer(release: &serde_json::Value, os: &str, arch: &str) -> Option<(String, Option<String>)> {
    if os != "macos" {
        return None;
    }
    let arch = if arch == "x86_64" { "x64" } else { arch };
    release["assets"].as_array()?.iter().find_map(|a| {
        let name = a["name"].as_str()?;
        let url = a["browser_download_url"].as_str()?;
        let fits = name.ends_with(&format!("_{arch}.dmg")) || name.ends_with("_universal.dmg");
        let sum = a["digest"].as_str().and_then(|d| d.strip_prefix("sha256:")).map(str::to_owned);
        (fits && url.starts_with(PAGES)).then(|| (url.to_owned(), sum))
    })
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
    let none = UpdateInfo::none(current);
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
    let (download, sha256) = installer(&json, std::env::consts::OS, std::env::consts::ARCH).unzip();
    let sha256 = sha256.flatten();
    Ok(UpdateInfo {
        latest: Some(tag.trim_start_matches(['v', 'V']).into()),
        newer: new > now,
        // Only ever this project's own release page.
        url: Some(json["html_url"].as_str().filter(|u| u.starts_with(PAGES)).unwrap_or(PAGES).into()),
        installs: sha256.is_some() && selfupdate::target_app().is_some(),
        download,
        sha256,
        ..none
    })
}

/// `force`: the user asked, so GitHub is asked now. Otherwise a recent answer is enough.
#[tauri::command]
pub async fn update_check(force: bool) -> AppResult<UpdateInfo> {
    blocking(move || {
        // Held during the request: project tabs that ask at the same moment share one answer.
        let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
        if !force {
            if let Some(known) = recent(last.as_ref(), Instant::now()) {
                return Ok(known);
            }
        }
        let found = ask_github();
        *last = Some((Instant::now(), found.as_ref().ok().cloned()));
        found
    })
    .await
}

/// The last answer while it is fresh; after a failed check, "nothing new" until it is time to retry.
fn recent(last: Option<&(Instant, Option<UpdateInfo>)>, now: Instant) -> Option<UpdateInfo> {
    let (at, found) = last?;
    let keep = if found.is_some() { FRESH } else { RETRY };
    (now.saturating_duration_since(*at) < keep)
        .then(|| found.clone().unwrap_or_else(|| UpdateInfo::none(env!("CARGO_PKG_VERSION"))))
}

/// The new app, checked and waiting beside the installed one.
static NEXT: Mutex<Option<PathBuf>> = Mutex::new(None);
/// DevLite is quitting to start as the new version.
static RESTART: AtomicBool = AtomicBool::new(false);

/// Downloads the newest version and gets it ready. The installed app does not change yet.
#[tauri::command]
pub async fn update_get(on_progress: Channel<u8>) -> AppResult<()> {
    blocking(move || {
        // Held to the end: a second click, or another window, waits and finds it done.
        let mut next = NEXT.lock().unwrap_or_else(|e| e.into_inner());
        if next.as_ref().is_some_and(|n| n.exists()) {
            return Ok(());
        }
        let found = LAST.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|(_, f)| f.clone());
        let missing = || AppError::NotFound("update. Check for updates again.".into());
        let found = found.filter(|f| f.newer).ok_or_else(missing)?;
        let (Some(url), Some(sum), Some(version)) = (found.download, found.sha256, found.latest) else {
            return Err(missing());
        };
        let app = selfupdate::target_app().ok_or_else(|| AppError::Unsupported("This copy of DevLite cannot replace itself. Move it to Applications first.".into()))?;
        let dir = std::env::temp_dir().join(format!("devlite-update-{}", std::process::id()));
        std::fs::create_dir_all(&dir)?;
        let dmg = dir.join("DevLite.dmg");
        let staged = selfupdate::download(&url, &sum, &dmg, |p| {
            let _ = on_progress.send(p);
        })
        .and_then(|()| selfupdate::stage(&dmg, &app, &version));
        let _ = std::fs::remove_file(&dmg);
        let _ = std::fs::remove_dir(&dir);
        *next = Some(staged?);
        Ok(())
    })
    .await
}

/// Quits (every project settles its unsaved work first) and starts as the new version.
#[tauri::command]
pub async fn update_restart(app: tauri::AppHandle, webview: tauri::Webview) -> AppResult<()> {
    if NEXT.lock().unwrap_or_else(|e| e.into_inner()).is_none() {
        return Err(AppError::NotFound("downloaded update".into()));
    }
    RESTART.store(true, Ordering::Relaxed);
    super::tabs::start_quit(&app, Some(webview.window().label()));
    Ok(())
}

/// True: DevLite runs from the disk image or the downloads, and can move itself to Applications.
#[tauri::command]
pub async fn app_place() -> AppResult<bool> {
    blocking(|| Ok(selfupdate::out_of_place())).await
}

/// Copies DevLite to Applications, then quits and opens it there.
#[tauri::command]
pub async fn app_move(app: tauri::AppHandle, webview: tauri::Webview) -> AppResult<()> {
    blocking(|| {
        let mut next = NEXT.lock().unwrap_or_else(|e| e.into_inner());
        let target = selfupdate::target_app().ok_or_else(|| AppError::Unsupported("DevLite cannot be moved from here. Drag it to Applications.".into()))?;
        *next = Some(selfupdate::stage_self(&target)?);
        Ok(())
    })
    .await?;
    update_restart(app, webview).await
}

/// The user stays, or quits for good.
pub fn keep_running() {
    RESTART.store(false, Ordering::Relaxed);
}

/// At the very end of the program: the new app takes the old one's place and opens. If it cannot,
/// the old one opens again.
pub fn finish() {
    if !RESTART.load(Ordering::Relaxed) {
        return;
    }
    let next = NEXT.lock().unwrap_or_else(|e| e.into_inner()).take();
    if let (Some(next), Some(app)) = (next, selfupdate::target_app()) {
        if let Err(e) = selfupdate::exchange(&next, &app) {
            log::error!("could not install the update: {e}");
        }
        selfupdate::open_after_exit(&app);
    }
}

fn ask_github() -> AppResult<UpdateInfo> {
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

    #[test]
    fn finds_the_installer_for_this_mac() {
        let asset = |name: &str| serde_json::json!({ "name": name, "browser_download_url": format!("{PAGES}download/v1.0.0/{name}") });
        let mut release = serde_json::json!({ "assets": [asset("notes.txt"), asset("DevLite_1.0.0_aarch64.dmg")] });
        let (url, sum) = installer(&release, "macos", "aarch64").unwrap();
        assert_eq!(sum, None);
        release["assets"][1]["digest"] = "sha256:ab12".into();
        assert_eq!(installer(&release, "macos", "aarch64").unwrap().1.as_deref(), Some("ab12"));
        assert_eq!(url, format!("{PAGES}download/v1.0.0/DevLite_1.0.0_aarch64.dmg"));
        assert_eq!(installer(&release, "macos", "x86_64"), None);
        assert_eq!(installer(&release, "linux", "aarch64"), None);
        let foreign = serde_json::json!({ "assets": [{ "name": "DevLite_1.0.0_aarch64.dmg", "browser_download_url": "https://example.com/a.dmg" }] });
        assert_eq!(installer(&foreign, "macos", "aarch64"), None);
    }

    #[test]
    fn asks_again_only_after_a_while() {
        let start = Instant::now();
        let after = |found: Option<UpdateInfo>, wait: Duration| recent(Some(&(start, found)), start + wait);
        let known = UpdateInfo { latest: Some("9.0.0".into()), newer: true, ..UpdateInfo::none("0.1.0") };
        assert_eq!(recent(None, start), None);
        assert_eq!(after(Some(known.clone()), RETRY), Some(known.clone()));
        assert_eq!(after(Some(known), FRESH), None);
        assert!(!after(None, Duration::from_secs(60)).unwrap().newer);
        assert_eq!(after(None, RETRY), None);
    }
}
