use super::*;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::mpsc;
use std::thread;

/// What the test server saw: request line, headers (lower-case names) and body.
struct Seen {
    line: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

/// Serves one request with `reply(seen) -> raw HTTP response` and reports what it received.
fn serve(reply: impl FnOnce(&Seen) -> Vec<u8> + Send + 'static) -> (String, mpsc::Receiver<Seen>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut r = BufReader::new(stream.try_clone().unwrap());
        let mut line = String::new();
        r.read_line(&mut line).unwrap();
        let mut headers = Vec::new();
        loop {
            let mut h = String::new();
            r.read_line(&mut h).unwrap();
            let h = h.trim_end();
            if h.is_empty() {
                break;
            }
            let (k, v) = h.split_once(':').unwrap();
            headers.push((k.trim().to_ascii_lowercase(), v.trim().to_string()));
        }
        let len = headers
            .iter()
            .find(|(k, _)| k == "content-length")
            .map(|(_, v)| v.parse::<usize>().unwrap())
            .unwrap_or(0);
        let mut body = vec![0; len];
        r.read_exact(&mut body).unwrap();
        let seen = Seen { line: line.trim_end().to_string(), headers, body };
        let out = reply(&seen);
        let mut w = stream;
        let _ = w.write_all(&out);
        let _ = w.flush();
        let _ = tx.send(seen);
    });
    (url, rx)
}

fn ok(content_type: &str, body: &[u8]) -> Vec<u8> {
    let mut v = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nX-Test: yes\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    v.extend_from_slice(body);
    v
}

fn req(url: &str, method: &str) -> HttpRequest {
    HttpRequest {
        id: 1,
        method: method.into(),
        url: url.into(),
        headers: vec![],
        body: HttpBody::None,
        timeout_ms: 5_000,
        follow_redirects: true,
        verify_tls: true,
    }
}

#[test]
fn get_returns_status_headers_body_size_and_time() {
    let (url, rx) = serve(|_| ok("application/json", br#"{"ok":true}"#));
    let mut r = req(&format!("{url}/items?page=2"), "GET");
    r.headers = vec![("Authorization".into(), "Bearer abc".into()), ("X-Multi".into(), "1".into())];
    let res = send(r).unwrap();
    assert_eq!(res.status, 200);
    assert_eq!(res.status_text, "OK");
    assert_eq!(res.body, r#"{"ok":true}"#);
    assert_eq!(res.encoding, BodyEncoding::Text);
    assert_eq!(res.size, 11);
    assert!(!res.truncated);
    assert!(res.headers.iter().any(|(k, v)| k == "x-test" && v == "yes"));
    let seen = rx.recv().unwrap();
    assert_eq!(seen.line, "GET /items?page=2 HTTP/1.1");
    assert!(seen.headers.contains(&("authorization".into(), "Bearer abc".into())));
    assert!(seen.headers.iter().any(|(k, v)| k == "user-agent" && v.starts_with("DevLite")));
}

#[test]
fn every_method_sends_its_body_and_error_statuses_are_responses() {
    for method in ["POST", "PUT", "PATCH", "DELETE", "OPTIONS", "PROPFIND"] {
        let (url, rx) = serve(|_| b"HTTP/1.1 404 Not Found\r\nContent-Length: 4\r\nConnection: close\r\n\r\nnope".to_vec());
        let mut r = req(&url, method);
        r.headers = vec![("Content-Type".into(), "application/json".into())];
        r.body = HttpBody::Text { text: r#"{"a":1}"#.into() };
        let res = send(r).unwrap();
        assert_eq!(res.status, 404, "{method}");
        assert_eq!(res.body, "nope");
        let seen = rx.recv().unwrap();
        assert!(seen.line.starts_with(&format!("{method} / ")), "{}", seen.line);
        assert_eq!(seen.body, br#"{"a":1}"#, "{method}");
    }
    // HEAD: no body comes back.
    let (url, _rx) = serve(|_| b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\n".to_vec());
    assert_eq!(send(req(&url, "HEAD")).unwrap().size, 0);
}

#[test]
fn multipart_sends_fields_and_files() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("photo.png");
    std::fs::write(&file, b"PNGDATA").unwrap();
    let (url, rx) = serve(|_| ok("text/plain", b"ok"));
    let mut r = req(&url, "POST");
    r.body = HttpBody::Multipart {
        parts: vec![
            MultipartPart { name: "ti\"tle".into(), value: "Hello \"you\"".into(), file: None },
            MultipartPart { name: "upload".into(), value: String::new(), file: Some(file.to_string_lossy().into()) },
        ],
    };
    send(r).unwrap();
    let seen = rx.recv().unwrap();
    let ct = &seen.headers.iter().find(|(k, _)| k == "content-type").unwrap().1;
    let boundary = ct.strip_prefix("multipart/form-data; boundary=").unwrap();
    let body = String::from_utf8(seen.body).unwrap();
    assert!(body.starts_with(&format!("--{boundary}\r\n")));
    assert!(body.contains("Content-Disposition: form-data; name=\"ti'tle\"\r\n\r\nHello \"you\"\r\n"));
    assert!(body.contains("name=\"upload\"; filename=\"photo.png\"\r\nContent-Type: image/png\r\n\r\nPNGDATA\r\n"));
    assert!(body.ends_with(&format!("--{boundary}--\r\n")));
}

#[test]
fn images_come_back_as_base64_and_other_binary_as_size_only() {
    let (url, _rx) = serve(|_| ok("image/png", &[0x89, b'P', b'N', b'G', 0, 1]));
    let res = send(req(&url, "GET")).unwrap();
    assert_eq!(res.encoding, BodyEncoding::Base64);
    assert_eq!(res.body, "iVBORwAB");
    let (url, _rx) = serve(|_| ok("application/octet-stream", &[0, 159, 146, 150]));
    let res = send(req(&url, "GET")).unwrap();
    assert_eq!(res.encoding, BodyEncoding::Binary);
    assert_eq!(res.size, 4);
}

#[test]
fn large_bodies_are_cut_off() {
    let big = vec![b'a'; MAX_BODY_BYTES + 1000];
    let (url, _rx) = serve(move |_| ok("text/plain", &big));
    let res = send(req(&url, "GET")).unwrap();
    assert!(res.truncated);
    assert_eq!(res.size as usize, MAX_BODY_BYTES);
    assert_eq!(res.body.len(), MAX_BODY_BYTES);
}

#[test]
fn timeouts_connection_errors_and_bad_urls_have_clear_messages() {
    // A server that accepts and never answers.
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let hold = thread::spawn(move || {
        let s = listener.accept().unwrap();
        thread::sleep(Duration::from_millis(1500));
        drop(s);
    });
    let mut r = req(&url, "GET");
    r.timeout_ms = 300;
    let err = send(r).unwrap_err().to_string();
    assert!(err.contains("timed out after 0.3 s"), "{err}");
    hold.join().unwrap();

    // Nothing listens on this port any more.
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let err = send(req(&format!("http://127.0.0.1:{port}"), "GET")).unwrap_err().to_string();
    assert!(err.contains("Could not connect") || err.contains("Network error"), "{err}");

    for bad in ["ftp://x", "file:///etc/passwd", "localhost:3000", "http://a b"] {
        assert!(send(req(bad, "GET")).is_err(), "{bad}");
    }
    assert!(send(req("http://localhost", "BAD METHOD")).is_err());
}

#[test]
fn redirects_are_followed_or_returned() {
    let (target, _t) = serve(|_| ok("text/plain", b"landed"));
    let t2 = target.clone();
    let (url, _rx) = serve(move |_| format!("HTTP/1.1 302 Found\r\nLocation: {t2}/x\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").into_bytes());
    assert_eq!(send(req(&url, "GET")).unwrap().body, "landed");

    let (url, _rx) = serve(|_| b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec());
    let mut r = req(&url, "GET");
    r.follow_redirects = false;
    let res = send(r).unwrap();
    assert_eq!(res.status, 302);
    assert!(res.headers.iter().any(|(k, v)| k == "location" && v == "http://127.0.0.1:1/"));
}

#[test]
fn base64_and_text_detection() {
    assert_eq!(base64(b""), "");
    assert_eq!(base64(b"f"), "Zg==");
    assert_eq!(base64(b"fo"), "Zm8=");
    assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    assert_eq!(encode_body("", "héllo".as_bytes(), false).1, BodyEncoding::Text);
    assert_eq!(encode_body("application/pdf", b"%PDF\0", false).1, BodyEncoding::Binary);
    // Cut inside a two-byte character: still text.
    let cut = &"é".as_bytes()[..1];
    assert_eq!(encode_body("text/plain", cut, true).1, BodyEncoding::Text);
}

/// Real HTTPS with the OS trust store. Needs the internet: `cargo test --lib -- --ignored https`.
#[test]
#[ignore]
fn https_against_a_public_site() {
    let res = send(req("https://example.com/", "GET")).unwrap();
    assert_eq!(res.status, 200);
    assert!(res.body.contains("Example Domain"));
}
