//! One-click update (macOS): gets the published installer, checks it, puts the new app beside the
//! old one, and exchanges them once DevLite has quit. Every step is started by the user, and the
//! old app stays as it is until the new one is whole.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use sha2::{Digest, Sha256};

use crate::error::{AppError, AppResult};
use crate::proc;

const ID: &str = "com.devlite.editor";
const MAX_BYTES: u64 = 300 * 1024 * 1024;
const NEXT: &str = ".DevLite-next.app";
const OLD: &str = ".DevLite-old.app";
const APPLICATIONS: &str = "/Applications";

fn failed(why: impl std::fmt::Display) -> AppError {
    AppError::Unsupported(format!("The update could not be installed: {why}"))
}

/// The installed app this program runs from, if it may be replaced: not a build in development,
/// not one started from the disk image.
pub fn installed_app() -> Option<PathBuf> {
    let exe = dunce::canonicalize(std::env::current_exe().ok()?).ok()?;
    replaceable(exe.ancestors().nth(3)?).then(|| exe.ancestors().nth(3).map(Path::to_path_buf))?
}

/// Where an update goes: the app itself, or, for one started from the disk image or a folder that
/// may not be changed, the Applications folder. None: a build in development, or not a Mac.
pub fn target_app() -> Option<PathBuf> {
    installed_app().or_else(|| {
        let me = running_app()?;
        let there = Path::new(APPLICATIONS).join("DevLite.app");
        (!me.to_string_lossy().contains("/target/") && may_write(Path::new(APPLICATIONS))).then_some(there)
    })
}

/// The app this program runs from.
fn running_app() -> Option<PathBuf> {
    let exe = dunce::canonicalize(std::env::current_exe().ok()?).ok()?;
    let app = exe.ancestors().nth(3)?;
    (cfg!(target_os = "macos") && app.extension().is_some_and(|e| e == "app")).then(|| app.to_path_buf())
}

/// It was started from the disk image or the downloads, not from where apps live.
pub fn out_of_place() -> bool {
    running_app().is_some_and(|me| misplaced(&me)) && target_app().is_some()
}

fn misplaced(app: &Path) -> bool {
    let text = app.to_string_lossy();
    !text.contains("/target/") && !text.contains("/Applications/")
}

/// Whether another DevLite runs from `app`: it has to quit before it is replaced.
fn in_use(app: &Path) -> bool {
    let program = app.join("Contents/MacOS/devlite");
    let program = program.to_string_lossy();
    running_app().as_deref() != Some(app)
        && run("/bin/ps", &["-axww".as_ref(), "-o".as_ref(), "comm=".as_ref()]).is_ok_and(|o| o.stdout.lines().any(|l| l.trim() == program))
}

fn free(app: &Path) -> AppResult<()> {
    if in_use(app) {
        return Err(AppError::Unsupported("Another DevLite is open. Quit it (⌘Q there), then try again.".into()));
    }
    Ok(())
}

/// Puts a copy of the running app beside `installed`, ready to take its place.
pub fn stage_self(installed: &Path) -> AppResult<PathBuf> {
    let me = running_app().ok_or_else(|| failed("this is not an app"))?;
    free(installed)?;
    let version = env!("CARGO_PKG_VERSION");
    if installed.exists() && info(installed, "CFBundleShortVersionString").is_ok_and(|there| newer(&there, version)) {
        return Err(AppError::Unsupported("A newer DevLite is in Applications already. Open that one.".into()));
    }
    let next = installed.with_file_name(NEXT);
    clear(&next)?;
    let done = must("it could not be copied", "/usr/bin/ditto", &[me.as_ref(), next.as_ref()]).and_then(|_| check(&next, installed, version));
    if let Err(e) = done {
        let _ = clear(&next);
        return Err(e);
    }
    Ok(next)
}

fn newer(a: &str, b: &str) -> bool {
    let n = |v: &str| v.split('.').map(|p| p.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    n(a) > n(b)
}

fn replaceable(app: &Path) -> bool {
    let text = app.to_string_lossy();
    cfg!(target_os = "macos")
        && app.extension().is_some_and(|e| e == "app")
        && !text.starts_with("/Volumes/")
        && !text.contains("/AppTranslocation/")
        && !text.contains("/target/")
        && app.parent().is_some_and(may_write)
}

#[cfg(unix)]
fn may_write(dir: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(c) = std::ffi::CString::new(dir.as_os_str().as_bytes()) else { return false };
    // SAFETY: a plain syscall on a string that ends with NUL.
    unsafe { libc::access(c.as_ptr(), libc::W_OK) == 0 }
}

#[cfg(not(unix))]
fn may_write(_: &Path) -> bool {
    false
}

/// Saves `from` as `to`, and checks it against the sum GitHub gives for it.
pub fn copy_checked(mut from: impl Read, total: Option<u64>, sha256: &str, to: &Path, mut progress: impl FnMut(u8)) -> AppResult<()> {
    let mut file = std::fs::File::create(to)?;
    let mut sum = Sha256::new();
    let mut buf = vec![0; 64 * 1024];
    let (mut got, mut said) = (0u64, 0u8);
    loop {
        let n = from.read(&mut buf).map_err(|_| failed("the connection broke. Try again."))?;
        if n == 0 {
            break;
        }
        got += n as u64;
        if got > MAX_BYTES {
            return Err(failed("the file is too large"));
        }
        sum.update(&buf[..n]);
        file.write_all(&buf[..n])?;
        if let Some(total) = total.filter(|t| *t > 0) {
            let now = u8::try_from((got * 100 / total).min(100)).unwrap_or(100);
            if now != said {
                said = now;
                progress(now);
            }
        }
    }
    file.sync_all()?;
    let sum: String = sum.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if sum.eq_ignore_ascii_case(sha256) {
        Ok(())
    } else {
        Err(failed("the download is not the published file"))
    }
}

pub fn download(url: &str, sha256: &str, to: &Path, progress: impl FnMut(u8)) -> AppResult<()> {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    let tls = TlsConfig::builder().provider(TlsProvider::NativeTls).root_certs(RootCerts::PlatformVerifier).build();
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .https_only(true)
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(20 * 60)))
        .timeout_connect(Some(Duration::from_secs(20)))
        .user_agent("DevLite")
        .tls_config(tls)
        .build()
        .into();
    let mut res = agent.get(url).call().map_err(|_| failed("GitHub could not be reached"))?;
    if !res.status().is_success() {
        return Err(failed(format!("GitHub answered with HTTP {}", res.status().as_u16())));
    }
    let total = res.headers().get("content-length").and_then(|v| v.to_str().ok()?.parse().ok());
    copy_checked(res.body_mut().as_reader(), total, sha256, to, progress)
}

fn run(program: &str, args: &[&std::ffi::OsStr]) -> AppResult<proc::Output> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    proc::run(cmd, None, Duration::from_secs(120), |_| ())
}

fn must(what: &str, program: &str, args: &[&std::ffi::OsStr]) -> AppResult<String> {
    let out = run(program, args)?;
    if out.code == Some(0) {
        return Ok(out.stdout);
    }
    log::warn!("{program}: {}", out.stderr.trim());
    Err(failed(what))
}

fn info(app: &Path, key: &str) -> AppResult<String> {
    let plist = app.join("Contents/Info.plist");
    must("its description could not be read", "/usr/bin/plutil", &["-extract".as_ref(), key.as_ref(), "raw".as_ref(), "-o".as_ref(), "-".as_ref(), plist.as_ref()])
        .map(|s| s.trim().to_owned())
}

/// Who signed it: the Apple team, or `None` for a signature without one.
fn team(app: &Path) -> Option<String> {
    let out = run("/usr/bin/codesign", &["-dv".as_ref(), app.as_ref()]).ok()?;
    let team = out.stderr.lines().find_map(|l| l.strip_prefix("TeamIdentifier="))?;
    (team != "not set").then(|| team.to_owned())
}

/// Takes the app out of the installer, checks it, and leaves it beside `installed`.
pub fn stage(dmg: &Path, installed: &Path, version: &str) -> AppResult<PathBuf> {
    let dir = installed.parent().ok_or_else(|| failed("no folder"))?;
    free(installed)?;
    let next = dir.join(NEXT);
    let mount = dmg.with_extension("mounted");
    std::fs::create_dir_all(&mount)?;
    must(
        "the installer could not be opened",
        "/usr/bin/hdiutil",
        &["attach".as_ref(), dmg.as_ref(), "-nobrowse".as_ref(), "-readonly".as_ref(), "-noautoopen".as_ref(), "-mountpoint".as_ref(), mount.as_ref()],
    )?;
    let copied = (|| {
        clear(&next)?;
        must("it could not be copied", "/usr/bin/ditto", &[mount.join("DevLite.app").as_ref(), next.as_ref()])
    })();
    let _ = run("/usr/bin/hdiutil", &["detach".as_ref(), mount.as_ref(), "-force".as_ref()]);
    let _ = std::fs::remove_dir(&mount);
    let checked = copied.and_then(|_| check(&next, installed, version));
    if let Err(e) = checked {
        let _ = clear(&next);
        return Err(e);
    }
    Ok(next)
}

fn check(next: &Path, installed: &Path, version: &str) -> AppResult<()> {
    must("its signature is broken", "/usr/bin/codesign", &["--verify".as_ref(), "--deep".as_ref(), "--strict".as_ref(), next.as_ref()])?;
    if info(next, "CFBundleIdentifier")? != ID || info(next, "CFBundleShortVersionString")? != version {
        return Err(failed("the installer holds another app or version"));
    }
    // Once DevLite is signed by a team, only that team may replace it.
    if let Some(team) = installed.exists().then(|| team(installed)).flatten() {
        if self::team(next).as_deref() != Some(team.as_str()) {
            return Err(failed("it is signed by someone else"));
        }
    }
    Ok(())
}

/// Removes one of the two hidden copies made here.
fn clear(app: &Path) -> AppResult<()> {
    debug_assert!(app.ends_with(NEXT) || app.ends_with(OLD));
    match std::fs::remove_dir_all(app) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// The new app takes the old one's place. If it cannot, the old one is back where it was.
pub fn exchange(next: &Path, installed: &Path) -> AppResult<()> {
    let old = installed.with_file_name(OLD);
    clear(&old)?;
    if !installed.exists() {
        std::fs::rename(next, installed)?;
        return Ok(());
    }
    std::fs::rename(installed, &old)?;
    if let Err(e) = std::fs::rename(next, installed) {
        std::fs::rename(&old, installed)?;
        return Err(e.into());
    }
    let _ = clear(&old);
    Ok(())
}

/// Opens `app` once this program has ended.
pub fn open_after_exit(app: &Path) {
    let mut cmd = Command::new("/bin/sh");
    cmd.args(["-c", r#"while /bin/kill -0 "$1" 2>/dev/null; do /bin/sleep 0.1; done; exec /usr/bin/open "$2""#, "sh"])
        .arg(std::process::id().to_string())
        .arg(app)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    if let Err(e) = cmd.spawn() {
        log::warn!("could not open the new version: {e}");
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    fn app(dir: &Path, name: &str, version: &str, id: &str) -> PathBuf {
        let app = dir.join(name);
        std::fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        std::fs::copy("/usr/bin/true", app.join("Contents/MacOS/devlite")).unwrap();
        std::fs::write(
            app.join("Contents/Info.plist"),
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>{id}</string><key>CFBundleShortVersionString</key><string>{version}</string><key>CFBundleExecutable</key><string>devlite</string></dict></plist>"#
            ),
        )
        .unwrap();
        must("sign", "/usr/bin/codesign", &["--force".as_ref(), "--sign".as_ref(), "-".as_ref(), app.as_ref()]).unwrap();
        app
    }

    fn dmg(dir: &Path, name: &str, version: &str, id: &str) -> PathBuf {
        let src = dir.join(format!("{name}-src"));
        std::fs::create_dir_all(&src).unwrap();
        app(&src, "DevLite.app", version, id);
        let out = dir.join(format!("{name}.dmg"));
        must("dmg", "/usr/bin/hdiutil", &["create".as_ref(), "-quiet".as_ref(), "-srcfolder".as_ref(), src.as_ref(), out.as_ref()]).unwrap();
        out
    }

    #[test]
    fn a_new_version_takes_the_place_of_the_old_one() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = dunce::canonicalize(tmp.path()).unwrap();
        let apps = dir.join("Applications");
        std::fs::create_dir(&apps).unwrap();
        let installed = app(&apps, "DevLite.app", "0.2.0", ID);
        let good = dmg(&dir, "good", "0.3.0", ID);

        // Not what was announced, or not DevLite: nothing changes.
        assert!(stage(&good, &installed, "0.4.0").is_err());
        assert!(stage(&dmg(&dir, "other", "0.3.0", "com.example.other"), &installed, "0.3.0").is_err());
        assert_eq!(std::fs::read_dir(&apps).unwrap().count(), 1);

        let next = stage(&good, &installed, "0.3.0").unwrap();
        assert_eq!(info(&installed, "CFBundleShortVersionString").unwrap(), "0.2.0", "until it is exchanged");
        exchange(&next, &installed).unwrap();
        assert_eq!(info(&installed, "CFBundleShortVersionString").unwrap(), "0.3.0");
        assert_eq!(std::fs::read_dir(&apps).unwrap().count(), 1, "nothing is left behind");

        assert!(exchange(&next, &installed).is_err());
        assert!(installed.join("Contents/Info.plist").exists(), "the old one is back");
    }

    #[test]
    fn only_the_published_file_is_kept() {
        let tmp = tempfile::tempdir().unwrap();
        let to = tmp.path().join("a");
        let sum = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
        let mut said = Vec::new();
        copy_checked(&b"hello"[..], Some(5), sum, &to, |p| said.push(p)).unwrap();
        assert_eq!(said, [100]);
        assert!(copy_checked(&b"hellO"[..], None, sum, &to, |_| ()).is_err());
    }

    #[test]
    fn only_an_installed_app_is_replaced() {
        assert!(!replaceable(Path::new("/Volumes/DevLite/DevLite.app")));
        assert!(!replaceable(Path::new("/private/var/folders/x/AppTranslocation/1/d/DevLite.app")));
        assert!(!replaceable(Path::new("/usr/bin")));
        assert_eq!(installed_app(), None, "a test is not an installed app");
    }

    #[test]
    fn an_app_that_is_not_there_yet_is_put_there() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = dunce::canonicalize(tmp.path()).unwrap();
        let apps = dir.join("Applications");
        std::fs::create_dir(&apps).unwrap();
        let installed = apps.join("DevLite.app");
        let next = stage(&dmg(&dir, "good", "0.3.0", ID), &installed, "0.3.0").unwrap();
        exchange(&next, &installed).unwrap();
        assert_eq!(info(&installed, "CFBundleShortVersionString").unwrap(), "0.3.0");
        assert_eq!(std::fs::read_dir(&apps).unwrap().count(), 1);
    }

    #[test]
    fn knows_where_an_app_belongs() {
        for ok in ["/Applications/DevLite.app", "/Users/a/Applications/DevLite.app", "/Users/a/x/target/release/DevLite.app"] {
            assert!(!misplaced(Path::new(ok)), "{ok}");
        }
        for not in ["/Volumes/DevLite/DevLite.app", "/Users/a/Downloads/DevLite.app", "/private/var/folders/x/AppTranslocation/1/d/DevLite.app"] {
            assert!(misplaced(Path::new(not)), "{not}");
        }
        assert!(newer("0.10.0", "0.9.9") && !newer("0.3.0", "0.3.0"));
    }

    /// The published release itself: `cargo test published -- --ignored`. Needs the internet.
    #[test]
    #[ignore = "downloads the newest release from GitHub"]
    fn the_published_release_installs_over_an_older_one() {
        let release: serde_json::Value = {
            let out = run("/usr/bin/curl", &["-fsSL".as_ref(), "https://api.github.com/repos/Ronak-25/devlight/releases/latest".as_ref()]).unwrap();
            serde_json::from_str(&out.stdout).unwrap()
        };
        let version = release["tag_name"].as_str().unwrap().trim_start_matches('v').to_owned();
        let asset = release["assets"].as_array().unwrap().iter().find(|a| a["name"].as_str().unwrap().ends_with("_aarch64.dmg")).unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let dir = dunce::canonicalize(tmp.path()).unwrap();
        let apps = dir.join("Applications");
        std::fs::create_dir(&apps).unwrap();
        let installed = app(&apps, "DevLite.app", "0.0.1", ID);
        let to = dir.join("DevLite.dmg");
        let mut last = 0;
        download(asset["browser_download_url"].as_str().unwrap(), asset["digest"].as_str().unwrap().strip_prefix("sha256:").unwrap(), &to, |p| last = p).unwrap();
        assert_eq!(last, 100);
        let next = stage(&to, &installed, &version).unwrap();
        exchange(&next, &installed).unwrap();
        assert_eq!(info(&installed, "CFBundleShortVersionString").unwrap(), version);
        must("signature", "/usr/bin/codesign", &["--verify".as_ref(), "--deep".as_ref(), "--strict".as_ref(), installed.as_ref()]).unwrap();
        // Not marked as a download, so macOS does not ask about it again.
        let marks = run("/usr/bin/xattr", &[installed.as_ref()]).unwrap().stdout;
        assert!(!marks.contains("com.apple.quarantine"), "{marks}");
    }
}
