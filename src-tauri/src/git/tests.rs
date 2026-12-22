//! Against real repositories: results must match the git CLI's own output.
use super::parse::EntryKind;
use super::*;
use std::collections::BTreeSet;
use std::fs;

fn git() -> Git {
    Git::find(&std::env::var("PATH").unwrap_or_default()).expect("git installed")
}

/// Runs the real CLI (for setup and as the reference).
fn sh(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn new_repo(dir: &Path) -> PathBuf {
    fs::create_dir_all(dir).unwrap();
    sh(dir, &["init", "-q", "-b", "main"]);
    // Isolate from the user's global config where it would change results.
    for (k, v) in [
        ("user.name", "DevLite Test"),
        ("user.email", "test@example.invalid"),
        ("commit.gpgsign", "false"),
        ("core.hooksPath", ".no-hooks"),
        ("pull.rebase", "false"),
    ] {
        sh(dir, &["config", k, v]);
    }
    dunce::canonicalize(dir).unwrap()
}

fn write(root: &Path, rel: &str, text: &str) {
    let p = root.join(rel);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, text).unwrap();
}

/// (X, Y, path, orig) from `git status --porcelain=v1 -z -uall`, the CLI reference.
fn cli_status(root: &Path) -> BTreeSet<(char, char, String, Option<String>)> {
    let raw = sh(
        root,
        &[
            "-c",
            "core.quotepath=false",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
        ],
    );
    let mut out = BTreeSet::new();
    let mut it = raw.split('\0').filter(|s| !s.is_empty());
    while let Some(rec) = it.next() {
        let mut c = rec.chars();
        let (x, y) = (c.next().unwrap(), c.next().unwrap());
        let path = rec[3..].to_string();
        let orig = if x == 'R' || x == 'C' {
            it.next().map(str::to_string)
        } else {
            None
        };
        out.insert((x, y, path, orig));
    }
    out
}

fn ours(st: &Status) -> BTreeSet<(char, char, String, Option<String>)> {
    let v1 = |c: char| if c == '.' { ' ' } else { c };
    st.entries
        .iter()
        .map(|e| {
            (
                v1(e.index),
                v1(e.worktree),
                e.path.clone(),
                e.orig_path.clone(),
            )
        })
        .collect()
}

#[test]
fn status_matches_cli_for_every_kind() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = new_repo(&tmp.path().join("r"));
    let g = git();
    write(&repo, "keep.txt", "1\n");
    write(&repo, "mod-unstaged.txt", "a\n");
    write(&repo, "mod-both.txt", "a\n");
    write(&repo, "del-unstaged.txt", "x\n");
    write(&repo, "del-staged.txt", "x\n");
    write(
        &repo,
        "rename me.txt",
        "same content for rename detection\nline 2\nline 3\n",
    );
    write(&repo, "conflict.txt", "base\n");
    write(&repo, "dir/nested ü.ts", "n\n");
    sh(&repo, &["add", "-A"]);
    sh(&repo, &["commit", "-q", "-m", "base"]);
    // A conflict: change conflict.txt differently on two branches and merge.
    sh(&repo, &["switch", "-q", "-c", "other"]);
    write(&repo, "conflict.txt", "theirs\n");
    sh(&repo, &["commit", "-qam", "theirs"]);
    sh(&repo, &["switch", "-q", "main"]);
    write(&repo, "conflict.txt", "ours\n");
    sh(&repo, &["commit", "-qam", "ours"]);
    let merge = Command::new("git")
        .args(["merge", "-q", "other"])
        .current_dir(&repo)
        .output()
        .unwrap();
    assert!(!merge.status.success(), "expected a conflict");

    write(&repo, "mod-unstaged.txt", "b\n");
    write(&repo, "mod-both.txt", "b\n");
    sh(&repo, &["add", "mod-both.txt"]);
    write(&repo, "mod-both.txt", "c\n");
    fs::remove_file(repo.join("del-unstaged.txt")).unwrap();
    sh(&repo, &["rm", "-q", "del-staged.txt"]);
    sh(&repo, &["mv", "rename me.txt", "renamed now.txt"]);
    write(&repo, "added.txt", "new\n");
    sh(&repo, &["add", "added.txt"]);
    write(&repo, "untracked/deep/ü ñ.md", "u\n");
    write(&repo, "dir/nested ü.ts", "changed\n");

    let st = status(&g, &repo, &repo).unwrap();
    assert_eq!(ours(&st), cli_status(&repo));
    assert_eq!(st.operation, Some("merge"));
    assert_eq!(st.branch.head.as_deref(), Some("main"));
    assert!(st
        .entries
        .iter()
        .any(|e| e.kind == EntryKind::Unmerged && e.path == "conflict.txt"));
    assert!(st
        .entries
        .iter()
        .any(|e| e.kind == EntryKind::Renamed && e.orig_path.as_deref() == Some("rename me.txt")));
    println!("{} entries in {} ms", st.entries.len(), st.elapsed_ms);
}

#[test]
fn status_is_scoped_to_a_workspace_subfolder() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = new_repo(&tmp.path().join("r"));
    let g = git();
    write(&repo, "outside.txt", "o\n");
    write(&repo, "pkg/inside.txt", "i\n");
    let ws = repo.join("pkg");
    assert_eq!(repo_root(&g, &ws).unwrap().as_deref(), Some(repo.as_path()));
    let st = status(&g, &repo, &ws).unwrap();
    let paths: Vec<_> = st.entries.iter().map(|e| e.path.as_str()).collect();
    assert_eq!(paths, vec!["pkg/inside.txt"]);
    assert!(repo_root(&g, tmp.path()).unwrap().is_none());
}

#[test]
fn stage_unstage_commit_with_and_without_head() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = new_repo(&tmp.path().join("r"));
    let g = git();
    write(&repo, "a.txt", "1\n");
    write(&repo, "b.txt", "1\n");
    // No HEAD yet: unstage must use `rm --cached`.
    stage(&g, &repo, &["a.txt".into(), "b.txt".into()]).unwrap();
    unstage(&g, &repo, &["b.txt".into()]).unwrap();
    assert_eq!(
        sh(&repo, &["diff", "--cached", "--name-only"]).trim(),
        "a.txt"
    );
    let msg = "Ünïcode subject\n\nBody line 1\n# not a comment with --cleanup=strip? it is stripped\nBody line 2\n";
    let c = commit(&g, &repo, msg, false).unwrap();
    assert_eq!(c.summary, "Ünïcode subject");
    assert_eq!(sh(&repo, &["log", "-1", "--format=%h"]).trim(), c.oid);
    assert_eq!(
        sh(&repo, &["log", "-1", "--format=%B"]).trim_end(),
        "Ünïcode subject\n\nBody line 1\nBody line 2"
    );
    // Deleted file + modification staged by path.
    fs::remove_file(repo.join("a.txt")).unwrap();
    stage(&g, &repo, &["a.txt".into()]).unwrap();
    assert_eq!(
        sh(&repo, &["diff", "--cached", "--name-status"]).trim(),
        "D\ta.txt"
    );
    unstage(&g, &repo, &["a.txt".into()]).unwrap();
    assert_eq!(sh(&repo, &["diff", "--cached", "--name-only"]).trim(), "");
    assert!(commit(&g, &repo, "   \n", false).is_err());
    // A path that looks like a pathspec is taken literally.
    write(&repo, "*.txt", "star\n");
    stage(&g, &repo, &["*.txt".into()]).unwrap();
    assert_eq!(
        sh(&repo, &["diff", "--cached", "--name-only"]).trim(),
        "*.txt"
    );
}

#[test]
fn push_pull_and_ahead_behind_with_a_local_remote() {
    let tmp = tempfile::tempdir().unwrap();
    let bare = tmp.path().join("remote.git");
    fs::create_dir_all(&bare).unwrap();
    sh(&bare, &["init", "-q", "--bare", "-b", "main"]);
    let a = new_repo(&tmp.path().join("a"));
    let g = git();
    sh(&a, &["remote", "add", "origin", bare.to_str().unwrap()]);
    write(&a, "f.txt", "1\n");
    stage(&g, &a, &["f.txt".into()]).unwrap();
    commit(&g, &a, "one", false).unwrap();
    // No upstream yet: push publishes with --set-upstream.
    let st = status(&g, &a, &a).unwrap();
    assert_eq!(st.branch.upstream, None);
    push(&g, &a, &st.branch).unwrap();
    let st = status(&g, &a, &a).unwrap();
    assert_eq!(st.branch.upstream.as_deref(), Some("origin/main"));
    assert_eq!((st.branch.ahead, st.branch.behind), (0, 0));

    // A second clone pushes; `a` fetches and is behind by one, then pulls.
    let b = tmp.path().join("b");
    sh(
        tmp.path(),
        &["clone", "-q", bare.to_str().unwrap(), b.to_str().unwrap()],
    );
    for (k, v) in [
        ("user.name", "B"),
        ("user.email", "b@example.invalid"),
        ("commit.gpgsign", "false"),
        ("core.hooksPath", ".no-hooks"),
    ] {
        sh(&b, &["config", k, v]);
    }
    write(&b, "g.txt", "2\n");
    sh(&b, &["add", "g.txt"]);
    sh(&b, &["commit", "-qm", "two"]);
    sh(&b, &["push", "-q"]);
    fetch(&g, &a).unwrap();
    let st = status(&g, &a, &a).unwrap();
    assert_eq!((st.branch.ahead, st.branch.behind), (0, 1));
    pull(&g, &a).unwrap();
    assert!(a.join("g.txt").exists());
    write(&a, "h.txt", "3\n");
    stage(&g, &a, &["h.txt".into()]).unwrap();
    commit(&g, &a, "three", false).unwrap();
    assert_eq!(status(&g, &a, &a).unwrap().branch.ahead, 1);
    let st = status(&g, &a, &a).unwrap();
    push(&g, &a, &st.branch).unwrap();
    assert_eq!(
        sh(&bare, &["log", "-1", "--format=%s", "main"]).trim(),
        "three"
    );

    // A rejected push reports git's message.
    write(&b, "i.txt", "4\n");
    sh(&b, &["add", "i.txt"]);
    sh(&b, &["commit", "-qm", "four"]);
    let gb = git();
    let bst = status(
        &gb,
        &dunce::canonicalize(&b).unwrap(),
        &dunce::canonicalize(&b).unwrap(),
    )
    .unwrap();
    let err = push(&gb, &dunce::canonicalize(&b).unwrap(), &bst.branch)
        .unwrap_err()
        .to_string();
    assert!(
        err.contains("rejected") || err.contains("fetch first"),
        "{err}"
    );
}

#[test]
fn branches_match_cli_and_names_are_validated() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = new_repo(&tmp.path().join("r"));
    let g = git();
    write(&repo, "a", "1\n");
    sh(&repo, &["add", "a"]);
    sh(&repo, &["commit", "-qm", "c1"]);
    create_branch(&g, &repo, "feature/one", None).unwrap();
    assert_eq!(
        sh(&repo, &["branch", "--show-current"]).trim(),
        "feature/one"
    );
    checkout(&g, &repo, "main", false, None).unwrap();
    assert_eq!(sh(&repo, &["branch", "--show-current"]).trim(), "main");
    let ours: BTreeSet<String> = branches(&g, &repo)
        .unwrap()
        .into_iter()
        .map(|b| b.name)
        .collect();
    let cli: BTreeSet<String> = sh(&repo, &["branch", "--format=%(refname:short)"])
        .lines()
        .map(str::to_string)
        .collect();
    assert_eq!(ours, cli);
    for bad in [
        "-f",
        "--orphan=x",
        "a..b",
        "has space",
        "x~1",
        "",
        "bad\nname",
    ] {
        assert!(
            create_branch(&g, &repo, bad, None).is_err(),
            "{bad:?} accepted"
        );
    }
    assert!(checkout(&g, &repo, "--detach", false, None).is_err());
}

#[test]
fn checkout_remote_branch_creates_tracking_branch() {
    let tmp = tempfile::tempdir().unwrap();
    let bare = tmp.path().join("remote.git");
    fs::create_dir_all(&bare).unwrap();
    sh(&bare, &["init", "-q", "--bare", "-b", "main"]);
    let a = new_repo(&tmp.path().join("a"));
    sh(&a, &["remote", "add", "origin", bare.to_str().unwrap()]);
    write(&a, "f", "1\n");
    sh(&a, &["add", "f"]);
    sh(&a, &["commit", "-qm", "c"]);
    sh(&a, &["push", "-q", "origin", "main", "main:topic"]);
    sh(&a, &["fetch", "-q"]);
    let g = git();
    let list = branches(&g, &a).unwrap();
    assert!(list.iter().any(|b| b.remote && b.name == "origin/topic"));
    checkout(&g, &a, "origin/topic", true, None).unwrap();
    assert_eq!(sh(&a, &["branch", "--show-current"]).trim(), "topic");
    assert_eq!(
        sh(&a, &["rev-parse", "--abbrev-ref", "topic@{upstream}"]).trim(),
        "origin/topic"
    );
}

#[test]
fn diff_contents_for_each_side() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = new_repo(&tmp.path().join("r"));
    let g = git();
    write(&repo, "f.txt", "head\n");
    write(&repo, "old.txt", "rename body\nmore\nlines\n");
    fs::write(repo.join("bin.dat"), [0u8, 1, 2, 3]).unwrap();
    sh(&repo, &["add", "-A"]);
    sh(&repo, &["commit", "-qm", "c"]);
    write(&repo, "f.txt", "staged\n");
    sh(&repo, &["add", "f.txt"]);
    write(&repo, "f.txt", "worktree\n");
    sh(&repo, &["mv", "old.txt", "new.txt"]);
    write(&repo, "u.txt", "untracked\n");

    let text = |s: &str| DiffSide::Text(s.into());
    let d = diff_contents(&g, &repo, &repo.join("f.txt"), "f.txt", None, true, false).unwrap();
    assert_eq!((d.original, d.modified), (text("head\n"), text("staged\n")));
    let d = diff_contents(&g, &repo, &repo.join("f.txt"), "f.txt", None, false, false).unwrap();
    assert_eq!(
        (d.original, d.modified),
        (text("staged\n"), text("worktree\n"))
    );
    let d = diff_contents(
        &g,
        &repo,
        &repo.join("new.txt"),
        "new.txt",
        Some("old.txt"),
        true,
        false,
    )
    .unwrap();
    assert_eq!(d.original, text("rename body\nmore\nlines\n"));
    let d = diff_contents(&g, &repo, &repo.join("u.txt"), "u.txt", None, false, false).unwrap();
    assert_eq!(
        (d.original, d.modified),
        (DiffSide::Missing, text("untracked\n"))
    );
    let d = diff_contents(
        &g,
        &repo,
        &repo.join("bin.dat"),
        "bin.dat",
        None,
        false,
        false,
    )
    .unwrap();
    assert_eq!(d.original, DiffSide::Binary);
}

#[test]
fn relative_paths_are_checked() {
    let repo = Path::new("/r");
    assert!(checked_rel(repo, repo, "a/b.txt").is_ok());
    assert!(checked_rel(repo, Path::new("/r/pkg"), "pkg/x").is_ok());
    for bad in ["../x", "/etc/passwd", "a/../../x", "", "./a", "a\0b"] {
        assert!(checked_rel(repo, repo, bad).is_err(), "{bad:?}");
    }
    assert!(matches!(
        checked_rel(repo, Path::new("/r/pkg"), "other/x"),
        Err(AppError::PathOutsideWorkspace)
    ));
}

#[test]
fn a_hanging_command_is_stopped_with_its_children() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = new_repo(&tmp.path().join("r"));
    // A pre-commit hook that hangs (and starts a child that would outlive a plain kill).
    let hooks = repo.join(".hooks");
    fs::create_dir_all(&hooks).unwrap();
    fs::write(
        hooks.join("pre-commit"),
        "#!/bin/sh
sleep 7431 &
sleep 7431
",
    )
    .unwrap();
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(hooks.join("pre-commit"), fs::Permissions::from_mode(0o755)).unwrap();
    sh(&repo, &["config", "core.hooksPath", ".hooks"]);
    let started = Instant::now();
    let err = git()
        .run(
            &repo,
            &["commit", "--allow-empty", "-m", "x"],
            None,
            Duration::from_millis(800),
        )
        .err()
        .expect("timed out");
    assert!(err.to_string().contains("did not finish"), "{err}");
    assert!(started.elapsed() < Duration::from_secs(5));
    std::thread::sleep(Duration::from_millis(300));
    let ps = Command::new("ps")
        .args(["-axo", "command="])
        .output()
        .unwrap();
    let left = String::from_utf8_lossy(&ps.stdout)
        .lines()
        .filter(|l| l.trim() == "sleep 7431")
        .count();
    assert_eq!(left, 0, "hook processes survived the timeout");
}

#[test]
fn log_pages_history_with_merges_and_details_list_files() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = new_repo(&tmp.path().join("r"));
    let g = git();
    // Empty repository: no history, no error.
    let empty = log(&g, &repo, 0, 50).unwrap();
    assert!(empty.commits.is_empty() && !empty.has_more);

    write(&repo, "a.txt", "1\n");
    sh(&repo, &["add", "."]);
    sh(&repo, &["commit", "-q", "-m", "root"]);
    sh(&repo, &["switch", "-q", "-c", "side"]);
    write(&repo, "b.txt", "side\n");
    sh(&repo, &["add", "."]);
    sh(&repo, &["commit", "-q", "-m", "side work"]);
    sh(&repo, &["switch", "-q", "main"]);
    sh(&repo, &["mv", "a.txt", "c.txt"]);
    sh(&repo, &["commit", "-q", "-m", "rename"]);
    sh(&repo, &["merge", "-q", "--no-ff", "-m", "merge side", "side"]);
    sh(&repo, &["tag", "v1"]);

    let all = log(&g, &repo, 0, 50).unwrap();
    let subjects: Vec<&str> = all.commits.iter().map(|c| c.subject.as_str()).collect();
    assert_eq!(subjects.len(), 4);
    assert_eq!(subjects[0], "merge side");
    assert_eq!(subjects[3], "root");
    assert_eq!(all.commits[0].parents.len(), 2);
    assert!(all.commits[0].refs.iter().any(|r| r == "HEAD -> refs/heads/main"));
    assert!(all.commits[0].refs.iter().any(|r| r == "tag: refs/tags/v1"));
    // Same order as the CLI.
    let cli = sh(&repo, &["log", "--date-order", "--format=%H", "--branches", "--tags", "HEAD"]);
    let ours: Vec<&str> = all.commits.iter().map(|c| c.hash.as_str()).collect();
    assert_eq!(ours, cli.lines().collect::<Vec<_>>());

    let page = log(&g, &repo, 1, 2).unwrap();
    assert_eq!(page.commits.len(), 2);
    assert!(page.has_more);
    assert_eq!(page.commits[0].hash, all.commits[1].hash);

    let rename = all.commits.iter().find(|c| c.subject == "rename").unwrap();
    let d = commit_details(&g, &repo, &rename.hash[..10]).unwrap();
    assert_eq!(d.hash, rename.hash);
    assert_eq!(d.message, "rename");
    assert_eq!(d.files.len(), 1);
    assert_eq!(d.files[0].status, "R");
    assert_eq!(d.files[0].path, "c.txt");
    let root = commit_details(&g, &repo, &all.commits[3].hash).unwrap();
    assert_eq!(root.files[0].path, "a.txt");
    assert_eq!(root.files[0].status, "A");
    // Never an option or a revision expression.
    assert!(commit_details(&g, &repo, "--all").is_err());
    assert!(commit_details(&g, &repo, "HEAD~1").is_err());
}

#[test]
fn discard_restores_the_staged_version_and_keeps_staged_changes() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = new_repo(&tmp.path().join("r"));
    let g = git();
    write(&repo, "a.txt", "one\n");
    write(&repo, "b.txt", "keep\n");
    stage(&g, &repo, &["a.txt".into(), "b.txt".into()]).unwrap();
    commit(&g, &repo, "init", false).unwrap();
    // a.txt: staged edit plus a further unstaged edit; b.txt: deleted in the working tree.
    write(&repo, "a.txt", "two\n");
    stage(&g, &repo, &["a.txt".into()]).unwrap();
    write(&repo, "a.txt", "three\n");
    fs::remove_file(repo.join("b.txt")).unwrap();
    write(&repo, "new.txt", "untracked\n");
    discard(&g, &repo, &["a.txt".into(), "b.txt".into()]).unwrap();
    assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "two\n");
    assert_eq!(fs::read_to_string(repo.join("b.txt")).unwrap(), "keep\n");
    assert!(repo.join("new.txt").exists());
    assert_eq!(sh(&repo, &["diff", "--cached", "--name-only"]).trim(), "a.txt");
    assert_eq!(sh(&repo, &["diff", "--name-only"]).trim(), "");
}

#[test]
fn stash_pop_and_undo_last_commit() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = new_repo(&tmp.path().join("r"));
    let g = git();
    // Undo with no commit at all fails; undo of the first commit leaves its files staged.
    assert!(undo_last_commit(&g, &repo).is_err());
    write(&repo, "a.txt", "1\n");
    stage(&g, &repo, &["a.txt".into()]).unwrap();
    commit(&g, &repo, "first", false).unwrap();
    undo_last_commit(&g, &repo).unwrap();
    assert!(!has_head(&g, &repo).unwrap());
    assert_eq!(sh(&repo, &["diff", "--cached", "--name-only"]).trim(), "a.txt");
    commit(&g, &repo, "first", false).unwrap();
    write(&repo, "a.txt", "2\n");
    stage(&g, &repo, &["a.txt".into()]).unwrap();
    commit(&g, &repo, "second", false).unwrap();
    undo_last_commit(&g, &repo).unwrap();
    assert_eq!(sh(&repo, &["log", "--format=%s"]).trim(), "first");
    assert_eq!(sh(&repo, &["diff", "--cached", "--name-only"]).trim(), "a.txt");
    // Stash takes tracked and untracked changes; pop brings them back.
    write(&repo, "new.txt", "u\n");
    assert_eq!(stash_count(&g, &repo).unwrap(), 0);
    stash(&g, &repo, Some("wip")).unwrap();
    assert_eq!(stash_count(&g, &repo).unwrap(), 1);
    assert!(!repo.join("new.txt").exists());
    assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "1\n");
    assert!(stash(&g, &repo, None).is_err());
    stash_pop(&g, &repo).unwrap();
    assert_eq!(stash_count(&g, &repo).unwrap(), 0);
    assert!(repo.join("new.txt").exists());
    assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "2\n");
    assert!(stash_pop(&g, &repo).is_err());
}

#[test]
fn clone_urls_and_folder_names() {
    for ok in [
        "https://github.com/Ronak-25/devlight.git",
        "http://example.com/a/b",
        "ssh://git@host:22/team/app.git",
        "git@github.com:owner/repo.git",
        "git://host/repo",
    ] {
        assert!(check_clone_url(ok).is_ok(), "{ok}");
    }
    for bad in ["", "--upload-pack=touch /tmp/x", "ext::sh -c id", "/etc", "file:///etc", "repo", "https://a b"] {
        assert!(check_clone_url(bad).is_err(), "{bad}");
    }
    assert_eq!(clone_folder_name("https://github.com/Ronak-25/devlight.git").as_deref(), Some("devlight"));
    assert_eq!(clone_folder_name("git@github.com:owner/repo.git").as_deref(), Some("repo"));
    assert_eq!(clone_folder_name("https://host/team/app/").as_deref(), Some("app"));
    assert_eq!(clone_folder_name("https://host/..").as_deref(), None);
}

#[test]
fn clones_a_local_repository_into_a_new_folder() {
    let g = git();
    let tmp = tempfile::tempdir().unwrap();
    let src = new_repo(&tmp.path().join("src"));
    fs::write(src.join("a.txt"), "1\n").unwrap();
    sh(&src, &["add", "a.txt"]);
    sh(&src, &["commit", "-q", "-m", "one"]);
    let dest = tempfile::tempdir().unwrap();
    // Local paths are refused for users, so clone through git:// is not possible here; call the
    // runner the same way `clone` does to check the folder handling.
    let name = "copy";
    remote_op_timeout(&g, dest.path(), &["clone", "--", src.to_str().unwrap(), name], CLONE_TIMEOUT).unwrap();
    assert!(dest.path().join(name).join(".git").exists());
    // An existing folder is refused before anything runs.
    std::fs::create_dir(dest.path().join("devlight")).unwrap();
    let err = clone(&g, dest.path(), "https://example.invalid/devlight.git").unwrap_err();
    assert!(err.to_string().contains("already exists"), "{err}");
}

#[test]
fn creates_a_branch_from_another_branch_or_a_tag() {
    let g = git();
    let tmp = tempfile::tempdir().unwrap();
    let repo = new_repo(&tmp.path().join("r"));
    fs::write(repo.join("a.txt"), "1\n").unwrap();
    sh(&repo, &["add", "a.txt"]);
    sh(&repo, &["commit", "-q", "-m", "one"]);
    sh(&repo, &["tag", "v1"]);
    fs::write(repo.join("a.txt"), "2\n").unwrap();
    sh(&repo, &["commit", "-qam", "two"]);
    let one = sh(&repo, &["rev-parse", "v1"]).trim().to_owned();
    let two = sh(&repo, &["rev-parse", "HEAD"]).trim().to_owned();

    assert_eq!(tags(&g, &repo).unwrap(), vec!["v1".to_string()]);
    // From a tag: the new branch starts there and is checked out.
    create_branch(&g, &repo, "fix/from-tag", Some("v1")).unwrap();
    assert_eq!(sh(&repo, &["rev-parse", "HEAD"]).trim(), one);
    assert_eq!(sh(&repo, &["branch", "--show-current"]).trim(), "fix/from-tag");
    // From another branch.
    create_branch(&g, &repo, "feature", Some("main")).unwrap();
    assert_eq!(sh(&repo, &["rev-parse", "HEAD"]).trim(), two);
    // From the current commit.
    create_branch(&g, &repo, "here", None).unwrap();
    assert_eq!(sh(&repo, &["branch", "--show-current"]).trim(), "here");
    // Bad start points and names are refused before anything changes.
    assert!(create_branch(&g, &repo, "x", Some("no-such-ref")).is_err());
    assert!(create_branch(&g, &repo, "y", Some("--orphan")).is_err());
    assert!(create_branch(&g, &repo, "-z", None).is_err());
    assert!(create_branch(&g, &repo, "feature", None).is_err(), "existing branch");
    assert_eq!(sh(&repo, &["branch", "--show-current"]).trim(), "here");
}

#[test]
fn switching_branch_with_blocking_changes_stashes_migrates_or_forces() {
    let g = git();
    let tmp = tempfile::tempdir().unwrap();
    let repo = new_repo(&tmp.path().join("r"));
    fs::write(repo.join("a.txt"), "base\n").unwrap();
    sh(&repo, &["add", "a.txt"]);
    sh(&repo, &["commit", "-q", "-m", "base"]);
    sh(&repo, &["branch", "other"]);
    fs::write(repo.join("a.txt"), "main\n").unwrap();
    sh(&repo, &["commit", "-qam", "main"]);
    let dirty = |r: &Path| fs::write(r.join("a.txt"), "local edit\n").unwrap();
    let current = |r: &Path| sh(r, &["branch", "--show-current"]).trim().to_owned();
    let stashes = |r: &Path| sh(r, &["stash", "list"]).lines().count();

    // Plain switch is refused and nothing changes.
    dirty(&repo);
    let err = checkout(&g, &repo, "other", false, None).unwrap_err().to_string();
    assert!(err.contains("overwritten by checkout"), "{err}");
    assert_eq!(current(&repo), "main");
    assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "local edit\n");

    // Stash & Checkout: switched, clean tree, the change is in the stash.
    checkout(&g, &repo, "other", false, Some(CheckoutMode::Stash)).unwrap();
    assert_eq!(current(&repo), "other");
    assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "base\n");
    assert_eq!(stashes(&repo), 1);
    sh(&repo, &["stash", "drop", "-q"]);

    // Force Checkout: switched and the local edit is gone.
    sh(&repo, &["switch", "-q", "main"]);
    dirty(&repo);
    checkout(&g, &repo, "other", false, Some(CheckoutMode::Force)).unwrap();
    assert_eq!(current(&repo), "other");
    assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "base\n");
    assert_eq!(stashes(&repo), 0);

    // Migrate Changes: an edit that applies cleanly comes along, and no stash is left.
    fs::write(repo.join("new.txt"), "untracked\n").unwrap();
    checkout(&g, &repo, "main", false, Some(CheckoutMode::Migrate)).unwrap();
    assert_eq!(current(&repo), "main");
    assert_eq!(fs::read_to_string(repo.join("new.txt")).unwrap(), "untracked\n");
    assert_eq!(stashes(&repo), 0);

    // Migrate with a conflicting edit: switched, conflict reported, change kept in the stash.
    dirty(&repo);
    let err = checkout(&g, &repo, "other", false, Some(CheckoutMode::Migrate)).unwrap_err().to_string();
    assert!(err.contains("conflict"), "{err}");
    assert_eq!(current(&repo), "other");
    assert_eq!(stashes(&repo), 1);
}
