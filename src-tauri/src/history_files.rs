//! Deleting saved notes in `~/.config/textpad/histories` from the Files sidebar
//! (CYBERNEURA-DEV-1721 / 1722).
//!
//! The frontend only sends bare file names. Every name is checked to be a `.md` file directly
//! inside the histories directory, and only regular files are removed (symlinks and
//! directories are skipped), so a crafted name cannot delete anything else.
//!
//! The histories directory is resolved once per command (`histories_dir` canonicalizes it), so
//! a histories directory kept as a symlink (dotfiles) works the same way as it does for the
//! sidebar list and for saving, and the listing and the deletion of one command use the same
//! real directory. Changes made by other processes between the confirmation dialog and the
//! deletion (replacing the directory or a file with another one) are outside what this
//! protects against; Textpad's own saves are serialized with deletion by the page's
//! switchFile queue.
//!
//! The pure functions take the directory as an argument so they can be tested without the
//! user's home directory.

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Upper bound for the "older than N days" setting (about 100 years).
pub const MAX_OLD_FILE_DAYS: u32 = 36_500;

/// The real path of `~/.config/textpad/histories`, or None when it does not exist yet.
pub fn histories_dir() -> Result<Option<PathBuf>, String> {
    let dir = dirs::home_dir()
        .ok_or("Could not find home directory")?
        .join(".config/textpad/histories");
    match fs::canonicalize(&dir) {
        Ok(real) if real.is_dir() => Ok(Some(real)),
        Ok(real) => Err(format!("{} is not a directory", real.display())),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!("Cannot open {}: {err}", dir.display())),
    }
}

/// Accept only a bare `*.md` name (no separators, no hidden files, no drive prefix).
pub fn is_valid_history_file_name(file_name: &str) -> bool {
    file_name.ends_with(".md")
        && !file_name.starts_with('.')
        && file_name.len() <= 255
        && !file_name.contains(['/', '\\', ':', '\0'])
        && Path::new(file_name).file_name() == Some(OsStr::new(file_name))
}

fn cutoff(days: u32, now: SystemTime) -> Result<SystemTime, String> {
    if days == 0 || days > MAX_OLD_FILE_DAYS {
        return Err(format!("Days must be between 1 and {MAX_OLD_FILE_DAYS}"));
    }
    Ok(now
        .checked_sub(Duration::from_secs(u64::from(days) * 86_400))
        .unwrap_or(SystemTime::UNIX_EPOCH))
}

/// The file's last modification time, or None when it is not a regular file.
fn regular_file_mtime(path: &Path) -> Option<SystemTime> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    metadata.modified().ok()
}

fn is_old(mtime: SystemTime, cutoff: SystemTime) -> bool {
    // "Not modified for N days": a file exactly N days old counts
    mtime <= cutoff
}

/// Saved notes not modified in the `days` days before `now`, sorted by name in descending
/// order (newest first for the UUIDv7 names Textpad creates, as in the sidebar).
/// Unlike the sidebar list this is not limited to the latest 200 files.
pub fn list_old_files(dir: &Path, days: u32, now: SystemTime) -> Result<Vec<String>, String> {
    let cutoff = cutoff(days, now)?;
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(format!("Cannot read {}: {err}", dir.display())),
    };
    let mut names: Vec<String> = entries
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| is_valid_history_file_name(name))
        .filter(|name| {
            regular_file_mtime(&dir.join(name)).is_some_and(|mtime| is_old(mtime, cutoff))
        })
        .collect();
    names.sort_by(|a, b| b.cmp(a));
    Ok(names)
}

/// Result of a delete request.
#[derive(Debug, Default, serde::Serialize, PartialEq)]
pub struct DeleteOutcome {
    pub deleted: Vec<String>,
    /// Names that were not deleted, with the reason
    pub skipped: Vec<(String, String)>,
}

/// The saved-note name of `path` when it is (or resolves to) a regular `*.md` file directly
/// inside `dir`. `dir` must already be canonical (`histories_dir`). Both sides are compared as
/// real paths, so an external file opened through a symlinked histories directory, or through
/// a symlink pointing at a saved note, is still recognized as that note.
pub fn history_name_for_path(dir: &Path, path: &Path) -> Result<Option<String>, String> {
    // A missing file is simply not a saved note. Any other failure (permission denied on the
    // way to the file) is reported, so the caller stops instead of treating the open note as
    // unrelated and deleting it
    let real = match fs::canonicalize(path) {
        Ok(real) => real,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("Cannot resolve {}: {err}", path.display())),
    };
    if real.parent() != Some(dir) || !real.is_file() {
        return Ok(None);
    }
    Ok(real
        .file_name()
        .and_then(OsStr::to_str)
        .filter(|name| is_valid_history_file_name(name))
        .map(str::to_string))
}

/// Delete the given saved notes. With `older_than_days`, each file's modification time is
/// checked again right before it is removed, so a note edited after the confirmation dialog
/// was shown is kept.
pub fn delete_files(
    dir: &Path,
    file_names: &[String],
    older_than_days: Option<u32>,
    now: SystemTime,
) -> Result<DeleteOutcome, String> {
    let cutoff = older_than_days.map(|days| cutoff(days, now)).transpose()?;
    let mut outcome = DeleteOutcome::default();
    for name in file_names {
        if !is_valid_history_file_name(name) {
            outcome
                .skipped
                .push((name.clone(), "Invalid saved file name".into()));
            continue;
        }
        let path = dir.join(name);
        let Some(mtime) = regular_file_mtime(&path) else {
            outcome
                .skipped
                .push((name.clone(), "Not a saved file".into()));
            continue;
        };
        if cutoff.is_some_and(|cutoff| !is_old(mtime, cutoff)) {
            outcome
                .skipped
                .push((name.clone(), "Modified recently".into()));
            continue;
        }
        match fs::remove_file(&path) {
            Ok(()) => outcome.deleted.push(name.clone()),
            Err(err) => outcome.skipped.push((name.clone(), err.to_string())),
        }
    }
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "textpad-history-files-{name}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn touch(dir: &Path, name: &str, age_days: u64) {
        let file = File::create(dir.join(name)).unwrap();
        let mtime = SystemTime::now() - Duration::from_secs(age_days * 86_400);
        file.set_modified(mtime).unwrap();
    }

    #[test]
    fn test_valid_history_file_name() {
        assert!(is_valid_history_file_name(
            "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.md"
        ));
        assert!(is_valid_history_file_name("note.md"));
        for name in [
            "",
            ".md",
            ".hidden.md",
            "note.txt",
            "../note.md",
            "dir/note.md",
            "dir\\note.md",
            "C:note.md",
            "note\0.md",
        ] {
            assert!(!is_valid_history_file_name(name), "{name:?}");
        }
    }

    #[test]
    fn test_list_old_files() {
        let dir = temp_dir("list");
        touch(&dir, "a-old.md", 40);
        touch(&dir, "f-exact.md", 0);
        touch(&dir, "b-new.md", 1);
        touch(&dir, "c-old.txt", 40);
        touch(&dir, ".d-old.md", 40);
        fs::create_dir(dir.join("e-dir.md")).unwrap();
        let now = SystemTime::now();
        assert_eq!(list_old_files(&dir, 30, now).unwrap(), ["a-old.md"]);
        // A file modified exactly `days` days ago counts as old
        let exact = fs::metadata(dir.join("f-exact.md"))
            .unwrap()
            .modified()
            .unwrap();
        assert_eq!(
            list_old_files(&dir, 2, exact + Duration::from_secs(2 * 86_400)).unwrap(),
            ["f-exact.md", "b-new.md", "a-old.md"]
        );
        // One second short of `days` days is not old yet
        assert_eq!(
            list_old_files(&dir, 2, exact + Duration::from_secs(2 * 86_400 - 1)).unwrap(),
            ["b-new.md", "a-old.md"]
        );
        assert_eq!(
            list_old_files(&dir, 1, now + Duration::from_secs(3600)).unwrap(),
            ["b-new.md", "a-old.md"]
        );
        assert!(list_old_files(&dir, 0, now).is_err());
        assert!(list_old_files(&dir.join("missing"), 30, now)
            .unwrap()
            .is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn test_delete_files_checks_names_and_age() {
        let dir = temp_dir("delete");
        touch(&dir, "old.md", 40);
        touch(&dir, "new.md", 1);
        touch(&dir, "plain.md", 1);
        let outside = dir.with_extension("outside.md");
        touch(
            dir.parent().unwrap(),
            outside.file_name().unwrap().to_str().unwrap(),
            40,
        );

        let names = vec![
            "old.md".to_string(),
            "new.md".to_string(),
            format!("../{}", outside.file_name().unwrap().to_str().unwrap()),
            "missing.md".to_string(),
        ];
        let outcome = delete_files(&dir, &names, Some(30), SystemTime::now()).unwrap();
        assert_eq!(outcome.deleted, ["old.md"]);
        let skipped: Vec<&str> = outcome.skipped.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(
            skipped,
            [names[1].as_str(), names[2].as_str(), names[3].as_str()]
        );
        assert!(!dir.join("old.md").exists());
        assert!(dir.join("new.md").exists());
        assert!(outside.exists());

        // Without an age limit the file is deleted regardless of its modification time
        let outcome =
            delete_files(&dir, &["plain.md".to_string()], None, SystemTime::now()).unwrap();
        assert_eq!(outcome.deleted, ["plain.md"]);

        fs::remove_file(&outside).unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn test_delete_files_skips_symlinks() {
        let dir = temp_dir("symlink");
        let target = dir.with_extension("target.md");
        File::create(&target).unwrap();
        std::os::unix::fs::symlink(&target, dir.join("link.md")).unwrap();
        let outcome =
            delete_files(&dir, &["link.md".to_string()], None, SystemTime::now()).unwrap();
        assert!(outcome.deleted.is_empty());
        assert!(target.exists());
        assert!(dir.join("link.md").symlink_metadata().is_ok());
        fs::remove_file(&target).unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn test_history_name_for_path_resolves_symlinks() {
        let base = temp_dir("resolve");
        let real_dir = base.join("real");
        fs::create_dir_all(&real_dir).unwrap();
        let real_dir = fs::canonicalize(&real_dir).unwrap();
        File::create(real_dir.join("note.md")).unwrap();
        File::create(real_dir.join("note.txt")).unwrap();
        // histories kept as a symlink to the real directory
        let linked_dir = base.join("histories");
        std::os::unix::fs::symlink(&real_dir, &linked_dir).unwrap();
        // a symlink elsewhere that points at a saved note
        let outside_link = base.join("outside.md");
        std::os::unix::fs::symlink(real_dir.join("note.md"), &outside_link).unwrap();

        File::create(base.join("other.md")).unwrap();
        let expected = Ok(Some("note.md".to_string()));
        assert_eq!(
            history_name_for_path(&real_dir, &real_dir.join("note.md")),
            expected
        );
        assert_eq!(
            history_name_for_path(&real_dir, &linked_dir.join("note.md")),
            expected
        );
        assert_eq!(history_name_for_path(&real_dir, &outside_link), expected);
        assert_eq!(
            history_name_for_path(&real_dir, &real_dir.join("note.txt")),
            Ok(None)
        );
        assert_eq!(
            history_name_for_path(&real_dir, &real_dir.join("missing.md")),
            Ok(None)
        );
        assert_eq!(
            history_name_for_path(&real_dir, &base.join("other.md")),
            Ok(None)
        );
        fs::remove_dir_all(&base).unwrap();
    }
}
