//! Pictures of Markdown documents: one pasted into the text is kept beside it, and one on the web
//! is fetched when the reader asks for it (the page itself never loads anything from outside).

use std::io::{Read, Write};
use std::path::Path;
use std::time::Duration;

use base64::prelude::{Engine, BASE64_STANDARD};

use crate::error::{AppError, AppResult};
use crate::filesystem::path_guard;

const MAX_BYTES: usize = 20 * 1024 * 1024;
const MAX_WEB_BYTES: u64 = 8 * 1024 * 1024;
const FOLDER: &str = "images";

/// By what the file begins with, not by what it says it is.
fn kind(data: &[u8]) -> Option<(&'static str, &'static str)> {
    let has = |at: usize, mark: &[u8]| data.get(at..at + mark.len()) == Some(mark);
    if has(0, b"\x89PNG\r\n\x1a\n") {
        Some(("png", "image/png"))
    } else if has(0, b"\xff\xd8\xff") {
        Some(("jpg", "image/jpeg"))
    } else if has(0, b"GIF8") {
        Some(("gif", "image/gif"))
    } else if has(0, b"RIFF") && has(8, b"WEBP") {
        Some(("webp", "image/webp"))
    } else if has(4, b"ftypavif") {
        Some(("avif", "image/avif"))
    } else {
        None
    }
}

/// Saves a pasted picture in `images/` beside `doc` and gives its path from there.
pub fn save(roots: &[std::path::PathBuf], doc: &Path, data: &str) -> AppResult<String> {
    if data.len() / 4 * 3 > MAX_BYTES {
        return Err(AppError::Unsupported("The picture is larger than 20 MB".into()));
    }
    let data = BASE64_STANDARD.decode(data).map_err(|_| AppError::Unsupported("The picture could not be read".into()))?;
    let (ext, _) = kind(&data).ok_or_else(|| AppError::Unsupported("Only PNG, JPEG, GIF, WebP and AVIF pictures can be pasted".into()))?;
    let doc = path_guard::resolve_existing(roots, doc)?;
    let parent = doc.parent().ok_or_else(|| AppError::InvalidPath("no folder".into()))?;
    let folder = path_guard::resolve_new(roots, parent, FOLDER)?;
    if !folder.exists() {
        std::fs::create_dir(&folder)?;
    }
    // Where a link may have led: still inside the project.
    let folder = path_guard::resolve_existing(roots, &folder)?;
    let stem = crate::markdown::slugify(&doc.file_stem().unwrap_or_default().to_string_lossy());
    let stem = if stem.is_empty() { "picture".to_owned() } else { stem };
    for n in 1..10_000 {
        let name = format!("{stem}-{n}.{ext}");
        match std::fs::OpenOptions::new().write(true).create_new(true).open(folder.join(&name)) {
            Ok(mut f) => {
                f.write_all(&data)?;
                return Ok(format!("{FOLDER}/{name}"));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.into()),
        }
    }
    Err(AppError::Unsupported("There are too many pictures of this document".into()))
}

/// The bytes as a `data:` address, if they are a picture. SVG has no mark of its own; in an
/// `<img>` it runs no scripts and loads nothing.
fn data_url(content_type: &str, data: &[u8]) -> Option<String> {
    let mime = match kind(data) {
        Some((_, mime)) => mime,
        None if content_type.split(';').next()?.trim().eq_ignore_ascii_case("image/svg+xml") => "image/svg+xml",
        None => return None,
    };
    Some(format!("data:{mime};base64,{}", BASE64_STANDARD.encode(data)))
}

/// Asks for a picture on the web: no cookies, no address of where it is shown.
pub fn fetch(url: &str) -> AppResult<String> {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    let failed = |why: &str| AppError::Http(format!("The picture could not be loaded: {why}"));
    crate::commands::markdown::external_url(url)?;
    if url.to_ascii_lowercase().starts_with("mailto:") {
        return Err(failed("not a web address"));
    }
    let tls = TlsConfig::builder().provider(TlsProvider::NativeTls).root_certs(RootCerts::PlatformVerifier).build();
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(20)))
        .user_agent("DevLite")
        .tls_config(tls)
        .build()
        .into();
    let mut res = agent.get(url).call().map_err(|_| failed("no answer"))?;
    if !res.status().is_success() {
        return Err(failed(&format!("HTTP {}", res.status().as_u16())));
    }
    let content_type = res.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or_default().to_owned();
    let mut data = Vec::new();
    res.body_mut().as_reader().take(MAX_WEB_BYTES + 1).read_to_end(&mut data).map_err(|_| failed("the connection broke"))?;
    if data.len() as u64 > MAX_WEB_BYTES {
        return Err(failed("larger than 8 MB"));
    }
    data_url(&content_type, &data).ok_or_else(|| failed("not a picture"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nrest";

    #[test]
    fn keeps_a_pasted_picture_beside_the_document() {
        let tmp = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(tmp.path()).unwrap();
        std::fs::create_dir(root.join("docs")).unwrap();
        let doc = root.join("docs/My Notes.md");
        std::fs::write(&doc, "x").unwrap();
        let roots = [root.clone()];
        let png = BASE64_STANDARD.encode(PNG);
        assert_eq!(save(&roots, &doc, &png).unwrap(), "images/my-notes-1.png");
        assert_eq!(save(&roots, &doc, &png).unwrap(), "images/my-notes-2.png");
        assert_eq!(std::fs::read(root.join("docs/images/my-notes-1.png")).unwrap(), PNG);
        assert!(save(&roots, &doc, &BASE64_STANDARD.encode(b"<script>")).is_err());
        assert!(save(&roots, Path::new("/etc/hosts"), &png).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn does_not_follow_a_link_out_of_the_project() {
        let (tmp, out) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let root = dunce::canonicalize(tmp.path()).unwrap();
        std::fs::write(root.join("a.md"), "x").unwrap();
        std::os::unix::fs::symlink(out.path(), root.join("images")).unwrap();
        assert!(save(std::slice::from_ref(&root), &root.join("a.md"), &BASE64_STANDARD.encode(PNG)).is_err());
        assert_eq!(std::fs::read_dir(out.path()).unwrap().count(), 0);
    }

    #[test]
    fn only_pictures_become_data_addresses() {
        assert!(data_url("text/html", PNG).unwrap().starts_with("data:image/png;base64,"));
        assert!(data_url("image/svg+xml; charset=utf-8", b"<svg/>").unwrap().starts_with("data:image/svg+xml;"));
        assert_eq!(data_url("text/html", b"<html>"), None);
        assert_eq!(data_url("image/png", b"<html>"), None);
    }

    #[test]
    fn fetches_from_a_server() {
        use std::net::TcpListener;
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let at = format!("http://{}/", l.local_addr().unwrap());
        std::thread::spawn(move || {
            for (status, body) in [("200 OK", PNG), ("404 Not Found", PNG)] {
                let (mut s, _) = l.accept().unwrap();
                let _ = s.read(&mut [0; 2048]);
                let _ = write!(s, "HTTP/1.1 {status}\r\nContent-Type: image/png\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = s.write_all(body);
            }
        });
        assert!(fetch(&at).unwrap().starts_with("data:image/png;base64,"));
        assert!(fetch(&at).is_err());
        assert!(fetch("file:///etc/hosts").is_err() && fetch("mailto:a@b.c").is_err());
    }
}
