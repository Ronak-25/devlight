//! Markdown preview and external links.

use std::path::{Path, PathBuf};
use std::time::Instant;

use serde::Serialize;

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::filesystem::path_guard;
use crate::markdown::{self, ImageResolver};
use crate::state::Ws;

/// Above this the preview is not rendered (the editor itself switches to large-file mode at 2 MB).
pub const MAX_MARKDOWN_BYTES: usize = 10 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderedMarkdown {
    html: String,
    render_ms: f64,
}

/// Resolves image URLs relative to the document (or to the root for "/x.png"), inside the
/// workspace only.
struct WorkspaceImages {
    roots: Vec<PathBuf>,
    base: PathBuf,
}

impl ImageResolver for WorkspaceImages {
    fn resolve(&self, url: &str) -> Option<PathBuf> {
        let candidate = match url.strip_prefix('/') {
            Some(rest) => self.roots.first()?.join(rest),
            None => self.base.join(url),
        };
        path_guard::resolve_existing(&self.roots, &candidate).ok()
    }
}

#[tauri::command]
pub async fn markdown_render(
    text: String,
    path: Option<String>,
    state: Ws,
) -> AppResult<RenderedMarkdown> {
    if text.len() > MAX_MARKDOWN_BYTES {
        return Err(AppError::Unsupported(
            "the document is too large to preview (over 10 MB)".into(),
        ));
    }
    let (roots, base) = {
        let roots = state.roots()?;
        let base = match path {
            Some(p) => roots
                .resolve_existing(Path::new(&p))?
                .parent()
                .map(Path::to_path_buf),
            None => None,
        };
        (roots.as_slice().to_vec(), base)
    };
    blocking(move || {
        let started = Instant::now();
        let html = match base {
            Some(base) => markdown::render(&text, &WorkspaceImages { roots, base }),
            None => markdown::render(&text, &markdown::NoImages),
        };
        Ok(RenderedMarkdown {
            html,
            render_ms: started.elapsed().as_secs_f64() * 1000.0,
        })
    })
    .await
}

/// Validates a URL for the system browser / mail client: http(s) or mailto, no whitespace or
/// control characters, bounded length.
pub fn external_url(url: &str) -> AppResult<&str> {
    let lower = url.to_ascii_lowercase();
    let scheme_ok = lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("mailto:");
    if !scheme_ok || url.len() > 4096 || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(AppError::Unsupported(
            "only http, https and mailto links can be opened".into(),
        ));
    }
    Ok(url)
}

/// Opens a link in the default browser. The URL is passed as a single argv entry (no shell).
#[tauri::command]
pub async fn open_external(url: String) -> AppResult<()> {
    let url = external_url(&url)?.to_string();
    blocking(move || open_in_browser(&url)).await
}

/// Opens a validated (see `external_url`) link in the default browser or mail app. Blocking.
pub fn open_in_browser(url: &str) -> AppResult<()> {
    let url = external_url(url)?;
    #[cfg(target_os = "macos")]
    let mut cmd = std::process::Command::new("/usr/bin/open");
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = std::process::Command::new("xdg-open");
    #[cfg(windows)]
    let mut cmd = {
        let mut c = std::process::Command::new("rundll32.exe");
        c.arg("url.dll,FileProtocolHandler");
        c
    };
    let status = cmd.arg(url).stdin(std::process::Stdio::null()).status()?;
    if status.success() {
        Ok(())
    } else {
        Err(AppError::Internal(
            "the system could not open the link".into(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::external_url;

    #[test]
    fn external_urls() {
        assert!(external_url("https://example.com/a?b=c").is_ok());
        assert!(external_url("mailto:a@b.c").is_ok());
        assert!(external_url("javascript:alert(1)").is_err());
        assert!(external_url("file:///etc/passwd").is_err());
        assert!(external_url("https://x.com/ -a Calculator").is_err());
        assert!(external_url("-a Calculator").is_err());
    }
}
