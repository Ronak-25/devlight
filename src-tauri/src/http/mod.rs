//! HTTP client for the API testing tool. Nothing here runs until the user sends a request:
//! no agent, thread or connection pool exists while the feature is unused.
//!
//! The frontend resolves variables, query and path parameters and authentication into the final
//! URL and headers; this side sends the request (including multipart bodies with files), measures
//! it and reads a bounded amount of the response.

use std::collections::HashSet;
use std::io::Read;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};

use crate::error::{AppError, AppResult};

/// Response bodies beyond this are cut off (the size still says how much arrived).
pub const MAX_BODY_BYTES: usize = 10 * 1024 * 1024;
/// Largest file a multipart body may attach.
const MAX_UPLOAD_BYTES: u64 = 50 * 1024 * 1024;
const MAX_TIMEOUT_MS: u64 = 10 * 60 * 1000;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequest {
    /// Client-chosen id, so the request can be cancelled.
    pub id: u64,
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    #[serde(default)]
    pub body: HttpBody,
    /// 0 means no timeout.
    #[serde(default)]
    pub timeout_ms: u64,
    #[serde(default = "yes")]
    pub follow_redirects: bool,
    #[serde(default = "yes")]
    pub verify_tls: bool,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Default, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HttpBody {
    #[default]
    None,
    /// Raw, JSON or url-encoded text; the frontend sets the Content-Type.
    Text { text: String },
    /// multipart/form-data: text fields and files read from disk.
    Multipart { parts: Vec<MultipartPart> },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MultipartPart {
    pub name: String,
    #[serde(default)]
    pub value: String,
    /// Absolute path of a file to attach instead of `value`.
    #[serde(default)]
    pub file: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponse {
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<(String, String)>,
    /// UTF-8 text, or base64 for images (`encoding`); empty for other binary bodies.
    pub body: String,
    pub encoding: BodyEncoding,
    /// Bytes received (whole body, or up to the cut-off when `truncated`).
    pub size: u64,
    pub truncated: bool,
    pub time_ms: u64,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum BodyEncoding {
    Text,
    Base64,
    /// Binary that is not shown (only its size).
    Binary,
}

fn cancelled() -> &'static Mutex<HashSet<u64>> {
    static SET: std::sync::OnceLock<Mutex<HashSet<u64>>> = std::sync::OnceLock::new();
    SET.get_or_init(|| Mutex::new(HashSet::new()))
}

/// Marks request `id` as cancelled: its body stops being read and the result is an error.
pub fn cancel(id: u64) {
    if let Ok(mut s) = cancelled().lock() {
        s.insert(id);
    }
}

fn take_cancelled(id: u64) -> bool {
    cancelled().lock().map(|mut s| s.remove(&id)).unwrap_or(false)
}

fn http_err(msg: impl Into<String>) -> AppError {
    AppError::Http(msg.into())
}

/// Readable messages for the common failures.
fn describe(e: ureq::Error, url: &str, timeout_ms: u64) -> AppError {
    use ureq::Error as E;
    match e {
        E::Timeout(_) => http_err(format!("The request timed out after {}.", seconds(timeout_ms))),
        E::HostNotFound => http_err(format!("Could not resolve the host of {url}. Check the address and your connection.")),
        E::ConnectionFailed => http_err(format!("Could not connect to {url}. Is the server running?")),
        E::BadUri(m) => http_err(format!("Invalid URL: {m}")),
        E::Tls(m) => http_err(format!("SSL/TLS error: {m}. For a self-signed certificate, turn off SSL verification.")),
        E::Io(io) => http_err(format!("Network error: {io}")),
        E::TooManyRedirects => http_err("Too many redirects."),
        other => {
            let m = other.to_string();
            if m.to_ascii_lowercase().contains("tls") || m.to_ascii_lowercase().contains("certificate") {
                http_err(format!("SSL/TLS error: {m}. For a self-signed certificate, turn off SSL verification."))
            } else {
                http_err(m)
            }
        }
    }
}

fn seconds(ms: u64) -> String {
    if ms % 1000 == 0 {
        format!("{} s", ms / 1000)
    } else {
        format!("{:.1} s", ms as f64 / 1000.0)
    }
}

fn check_url(url: &str) -> AppResult<()> {
    let lower = url.trim_start().to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err(http_err("Only http:// and https:// URLs can be requested."));
    }
    if url.chars().any(|c| c.is_control() || c == ' ') {
        return Err(http_err("The URL contains spaces or control characters; encode them first."));
    }
    Ok(())
}

fn mime_for(path: &Path) -> &'static str {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "json" => "application/json",
        "txt" | "log" | "md" | "csv" => "text/plain",
        "html" | "htm" => "text/html",
        "xml" => "application/xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
}

/// Header-safe quoted string for Content-Disposition.
fn quoted(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_control())
        .map(|c| if c == '"' { '\'' } else { c })
        .collect()
}

/// Builds a multipart/form-data body; returns (boundary, bytes).
pub fn multipart(parts: &[MultipartPart]) -> AppResult<(String, Vec<u8>)> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let boundary = format!("----DevLiteBoundary{nanos:x}");
    let mut out = Vec::new();
    for p in parts {
        out.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        match &p.file {
            Some(file) => {
                let path = Path::new(file);
                let meta = std::fs::metadata(path).map_err(|e| http_err(format!("Cannot read {file}: {e}")))?;
                if !meta.is_file() {
                    return Err(http_err(format!("{file} is not a file.")));
                }
                if meta.len() > MAX_UPLOAD_BYTES {
                    return Err(http_err(format!("{file} is larger than 50 MB.")));
                }
                let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
                out.extend_from_slice(
                    format!(
                        "Content-Disposition: form-data; name=\"{}\"; filename=\"{}\"\r\nContent-Type: {}\r\n\r\n",
                        quoted(&p.name),
                        quoted(name),
                        mime_for(path)
                    )
                    .as_bytes(),
                );
                out.extend_from_slice(&std::fs::read(path).map_err(|e| http_err(format!("Cannot read {file}: {e}")))?);
            }
            None => {
                out.extend_from_slice(format!("Content-Disposition: form-data; name=\"{}\"\r\n\r\n", quoted(&p.name)).as_bytes());
                out.extend_from_slice(p.value.as_bytes());
            }
        }
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    Ok((boundary, out))
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn base64(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.push(B64[(n >> 18) as usize & 63] as char);
        out.push(B64[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { B64[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { B64[n as usize & 63] as char } else { '=' });
    }
    out
}

/// How a body is handed to the UI: text, an image to preview, or just its size.
pub fn encode_body(content_type: &str, bytes: &[u8], truncated: bool) -> (String, BodyEncoding) {
    let ct = content_type.to_ascii_lowercase();
    if ct.starts_with("image/") && !ct.contains("svg") && !truncated {
        return (base64(bytes), BodyEncoding::Base64);
    }
    let textual = ct.starts_with("text/")
        || ct.contains("json")
        || ct.contains("xml")
        || ct.contains("javascript")
        || ct.contains("x-www-form-urlencoded")
        || ct.contains("graphql")
        || ct.contains("yaml")
        || ct.is_empty();
    // A cut-off body may end inside a multi-byte character: that is still text.
    let valid = match std::str::from_utf8(bytes) {
        Ok(_) => true,
        Err(e) => truncated && e.error_len().is_none(),
    };
    if (textual || valid) && !bytes.contains(&0) {
        return (String::from_utf8_lossy(bytes).into_owned(), BodyEncoding::Text);
    }
    (String::new(), BodyEncoding::Binary)
}

/// Sends one request and reads up to `MAX_BODY_BYTES` of the response.
pub fn send(req: HttpRequest) -> AppResult<HttpResponse> {
    let id = req.id;
    let result = send_inner(req);
    take_cancelled(id);
    result
}

fn send_inner(req: HttpRequest) -> AppResult<HttpResponse> {
    let url = req.url.trim().to_string();
    check_url(&url)?;
    let method = ureq::http::Method::from_bytes(req.method.trim().to_ascii_uppercase().as_bytes())
        .map_err(|_| http_err(format!("Invalid method: {}", req.method)))?;
    let timeout_ms = req.timeout_ms.min(MAX_TIMEOUT_MS);

    let tls = TlsConfig::builder()
        .provider(TlsProvider::NativeTls)
        .root_certs(RootCerts::PlatformVerifier)
        .disable_verification(!req.verify_tls)
        .build();
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .allow_non_standard_methods(true)
        .max_redirects(if req.follow_redirects { 10 } else { 0 })
        .timeout_global((timeout_ms > 0).then(|| Duration::from_millis(timeout_ms)))
        .user_agent("DevLite-API/0.1")
        .tls_config(tls)
        .build()
        .into();

    let mut builder = ureq::http::Request::builder().method(method).uri(&url);
    let has = |name: &str| req.headers.iter().any(|(k, _)| k.trim().eq_ignore_ascii_case(name));
    for (k, v) in &req.headers {
        let k = k.trim();
        if k.is_empty() {
            continue;
        }
        builder = builder.header(k, v.as_str());
    }
    let body: Vec<u8> = match &req.body {
        HttpBody::None => Vec::new(),
        HttpBody::Text { text } => text.clone().into_bytes(),
        HttpBody::Multipart { parts } => {
            let (boundary, bytes) = multipart(parts)?;
            if !has("content-type") {
                builder = builder.header("Content-Type", format!("multipart/form-data; boundary={boundary}"));
            }
            bytes
        }
    };
    let request = builder.body(body).map_err(|e| http_err(format!("Invalid request: {e}")))?;

    let started = Instant::now();
    let mut response = agent.run(request).map_err(|e| describe(e, &url, timeout_ms))?;
    if take_cancelled(req.id) {
        return Err(http_err("Request cancelled."));
    }

    let status = response.status();
    let headers: Vec<(String, String)> = response
        .headers()
        .iter()
        .map(|(k, v)| (k.as_str().to_string(), String::from_utf8_lossy(v.as_bytes()).into_owned()))
        .collect();
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    let mut reader = response.body_mut().with_config().limit(u64::MAX).reader();
    let mut bytes = Vec::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut truncated = false;
    loop {
        if take_cancelled(req.id) {
            return Err(http_err("Request cancelled."));
        }
        let n = match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) => {
                let m = e.to_string();
                if m.to_ascii_lowercase().contains("timeout") || m.to_ascii_lowercase().contains("timed out") {
                    return Err(http_err(format!("The request timed out after {}.", seconds(timeout_ms))));
                }
                return Err(http_err(format!("Error while reading the response: {m}")));
            }
        };
        let room = MAX_BODY_BYTES - bytes.len();
        if n > room {
            bytes.extend_from_slice(&buf[..room]);
            truncated = true;
            break;
        }
        bytes.extend_from_slice(&buf[..n]);
    }
    let time_ms = started.elapsed().as_millis() as u64;
    let size = bytes.len() as u64;
    let (body, encoding) = encode_body(&content_type, &bytes, truncated);
    Ok(HttpResponse {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or("").to_string(),
        headers,
        body,
        encoding,
        size,
        truncated,
        time_ms,
    })
}

#[cfg(test)]
mod tests;
