//! Kept outside the project, in the app's own data folder:
//! - versions: the text of a file at each save, to go back to;
//! - drafts: text typed but not saved yet, to bring back after a crash or a power cut.
//!
//! One folder per project, one per file in it, named by a hash of the path.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};

use super::now_ms;
use crate::error::{AppError, AppResult};

pub const MAX_FILE_BYTES: usize = 1024 * 1024;
const MAX_VERSIONS: usize = 50;
/// Saves this close together (saving by itself while typing) are one version.
const SAME_SAVE_MS: i64 = 10_000;
const MAX_AGE: Duration = Duration::from_secs(30 * 24 * 3600);
const MAX_PROJECT_BYTES: u64 = 100 * 1024 * 1024;
pub const MAX_DRAFT_BYTES: usize = 5 * 1024 * 1024;

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Version {
    /// When it was saved, in milliseconds; also its name.
    pub id: i64,
    pub size: u64,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub path: String,
    pub content: String,
    /// Of the file the text was typed over.
    pub mtime_ms: i64,
}

pub fn hash(path: &Path) -> String {
    let h = path.as_os_str().as_encoded_bytes().iter().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| {
        (h ^ u64::from(*b)).wrapping_mul(0x0100_0000_01b3)
    });
    format!("{h:016x}")
}

/// Only the user may read what is kept here.
pub fn private_dir(dir: &Path) -> AppResult<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Written whole or not at all: a crash in the middle leaves the one before.
pub fn write_whole(file: &Path, data: &[u8]) -> AppResult<()> {
    let tmp = file.with_extension("tmp");
    fs::write(&tmp, data)?;
    fs::rename(&tmp, file)?;
    Ok(())
}

/// Files that hold keys and passwords are not copied anywhere.
pub fn is_secret(path: &Path) -> bool {
    let name = path.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    let ext = Path::new(&name).extension().and_then(|e| e.to_str()).unwrap_or("");
    name.starts_with(".env") || name.starts_with("id_") || name.contains("credential") || name.contains("secret") || matches!(ext, "pem" | "key" | "p12" | "pfx" | "keystore")
}

pub struct Store {
    history: PathBuf,
    drafts: PathBuf,
}

impl Store {
    pub fn new(data_dir: &Path, root: &Path) -> Self {
        let project = hash(root);
        Self {
            history: data_dir.join("history").join(&project),
            drafts: data_dir.join("drafts").join(project),
        }
    }

    fn ids(dir: &Path) -> Vec<Version> {
        let mut out: Vec<Version> = fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| {
                let id = e.file_name().to_str()?.strip_suffix(".txt")?.parse().ok()?;
                Some(Version { id, size: e.metadata().ok()?.len() })
            })
            .collect();
        out.sort_by_key(|v| std::cmp::Reverse(v.id));
        out
    }

    /// Newest first.
    pub fn versions(&self, file: &Path) -> Vec<Version> {
        Self::ids(&self.history.join(hash(file)))
    }

    pub fn read(&self, file: &Path, id: i64) -> AppResult<String> {
        fs::read_to_string(self.history.join(hash(file)).join(format!("{id}.txt")))
            .map_err(|_| AppError::NotFound("this version; it may have been removed to save space".into()))
    }

    /// Around a save: the text there was, if something else wrote it, and the new one.
    pub fn record(&self, file: &Path, before: Option<&str>, after: &str) -> AppResult<()> {
        self.record_at(file, before, after, now_ms())
    }

    fn record_at(&self, file: &Path, before: Option<&str>, after: &str, now: i64) -> AppResult<()> {
        if is_secret(file) || after.len() > MAX_FILE_BYTES || before == Some(after) {
            return Ok(());
        }
        let dir = self.history.join(hash(file));
        private_dir(&dir)?;
        let versions = Self::ids(&dir);
        let last = versions.first();
        let last_text = last.and_then(|v| fs::read_to_string(dir.join(format!("{}.txt", v.id))).ok());
        let mut changed_elsewhere = false;
        if let Some(before) = before.filter(|b| b.len() <= MAX_FILE_BYTES && !b.is_empty() && Some(*b) != last_text.as_deref()) {
            write_whole(&dir.join(format!("{}.txt", now - 1)), before.as_bytes())?;
            changed_elsewhere = true;
        }
        write_whole(&dir.join(format!("{now}.txt")), after.as_bytes())?;
        // The one just replaced goes, unless it is the first there was.
        if let Some(v) = last.filter(|v| !changed_elsewhere && now - v.id < SAME_SAVE_MS && versions.len() > 1) {
            let _ = fs::remove_file(dir.join(format!("{}.txt", v.id)));
        }
        for v in Self::ids(&dir).iter().skip(MAX_VERSIONS) {
            let _ = fs::remove_file(dir.join(format!("{}.txt", v.id)));
        }
        Ok(())
    }

    /// Once per project opened: versions over a month old go, then the oldest over the limit.
    pub fn tidy(&self) {
        let mut all: Vec<(SystemTime, u64, PathBuf)> = Vec::new();
        for dir in fs::read_dir(&self.history).into_iter().flatten().flatten() {
            for f in fs::read_dir(dir.path()).into_iter().flatten().flatten() {
                if let Ok(m) = f.metadata() {
                    all.push((m.modified().unwrap_or(SystemTime::UNIX_EPOCH), m.len(), f.path()));
                }
            }
        }
        all.sort_by_key(|f| std::cmp::Reverse(f.0));
        let mut kept = 0;
        for (time, size, path) in all {
            kept += size;
            if kept > MAX_PROJECT_BYTES || time.elapsed().is_ok_and(|a| a > MAX_AGE) {
                let _ = fs::remove_file(&path);
                // Only when it is empty.
                let _ = path.parent().map(fs::remove_dir);
            }
        }
    }

    pub fn set_draft(&self, draft: &Draft) -> AppResult<()> {
        if draft.content.len() > MAX_DRAFT_BYTES {
            return Err(AppError::Unsupported("too large to keep a copy of".into()));
        }
        private_dir(&self.drafts)?;
        let json = serde_json::to_vec(draft).map_err(AppError::internal)?;
        write_whole(&self.drafts.join(format!("{}.json", hash(Path::new(&draft.path)))), &json)
    }

    pub fn clear_draft(&self, path: &Path) -> AppResult<()> {
        match fs::remove_file(self.drafts.join(format!("{}.json", hash(path)))) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }

    pub fn drafts(&self) -> Vec<Draft> {
        let mut out: Vec<Draft> = fs::read_dir(&self.drafts)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
            .filter_map(|e| serde_json::from_slice(&fs::read(e.path()).ok()?).ok())
            .collect();
        out.sort_by(|a, b| a.path.cmp(&b.path));
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, Store) {
        let d = tempfile::tempdir().unwrap();
        let s = Store::new(d.path(), Path::new("/w"));
        (d, s)
    }
    fn texts(s: &Store, f: &Path) -> Vec<String> {
        s.versions(f).iter().map(|v| s.read(f, v.id).unwrap()).collect()
    }

    #[test]
    fn keeps_the_first_text_and_each_save() {
        let (_d, s) = store();
        let f = Path::new("/w/a.txt");
        s.record_at(f, Some("0"), "1", 100_000).unwrap();
        s.record_at(f, Some("1"), "2", 200_000).unwrap();
        assert_eq!(texts(&s, f), ["2", "1", "0"]);
        // Nothing new.
        s.record_at(f, Some("2"), "2", 300_000).unwrap();
        assert_eq!(s.versions(f).len(), 3);
        // Another program wrote the file meanwhile.
        s.record_at(f, Some("theirs"), "3", 400_000).unwrap();
        assert_eq!(texts(&s, f), ["3", "theirs", "2", "1", "0"]);
        assert!(s.versions(Path::new("/w/b.txt")).is_empty());
    }

    #[test]
    fn saves_in_a_row_are_one_version() {
        let (_d, s) = store();
        let f = Path::new("/w/a.txt");
        s.record_at(f, Some("0"), "1", 100_000).unwrap();
        s.record_at(f, Some("1"), "12", 102_000).unwrap();
        s.record_at(f, Some("12"), "123", 104_000).unwrap();
        assert_eq!(texts(&s, f), ["123", "0"]);
    }

    #[test]
    fn has_limits_and_keeps_no_secrets() {
        let (_d, s) = store();
        let f = Path::new("/w/a.txt");
        for i in 0..70 {
            s.record_at(f, None, &i.to_string(), i64::from(i) * 100_000).unwrap();
        }
        assert_eq!(s.versions(f).len(), MAX_VERSIONS);
        assert_eq!(texts(&s, f)[0], "69");
        for name in [".env", ".env.local", "server.key", "id_rsa"] {
            let f = Path::new("/w").join(name);
            s.record(&f, Some("a"), "b").unwrap();
            assert!(s.versions(&f).is_empty(), "{name}");
        }
        s.tidy();
        assert_eq!(s.versions(f).len(), MAX_VERSIONS);
    }

    #[test]
    fn drafts_come_back_until_cleared() {
        let (d, s) = store();
        let draft = |p: &str, c: &str| Draft { path: p.into(), content: c.into(), mtime_ms: 5 };
        s.set_draft(&draft("/w/b", "é\n")).unwrap();
        s.set_draft(&draft("/w/a", "1")).unwrap();
        s.set_draft(&draft("/w/a", "2")).unwrap();
        assert_eq!(s.drafts(), [draft("/w/a", "2"), draft("/w/b", "é\n")]);
        assert!(Store::new(d.path(), Path::new("/other")).drafts().is_empty());
        s.clear_draft(Path::new("/w/a")).unwrap();
        s.clear_draft(Path::new("/w/a")).unwrap();
        assert_eq!(s.drafts().len(), 1);
    }
}
