use anyhow::{bail, Result};
use std::path::Path;
use std::process::Command;

pub fn git(dir: &Path, args: &[&str]) -> Result<String> {
    let out = Command::new("git").args(args).current_dir(dir).output()?;
    if !out.status.success() {
        let mut msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if msg.is_empty() {
            msg = String::from_utf8_lossy(&out.stdout).trim().to_string();
        }
        bail!("git {}: {}", args.join(" "), msg);
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

pub fn is_dirty(dir: &Path, untracked: bool) -> Result<bool> {
    let flag = if untracked { "-unormal" } else { "-uno" };
    Ok(!git(dir, &["status", "--porcelain", flag])?.is_empty())
}

pub fn current_branch(dir: &Path) -> Option<String> {
    git(dir, &["rev-parse", "--abbrev-ref", "HEAD"]).ok()
}

pub fn commits_since(dir: &Path, base: &str) -> u32 {
    git(dir, &["rev-list", "--count", &format!("{base}..HEAD")])
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(0)
}

/// Commits everything left in a worktree. Returns true if a commit was made.
pub fn commit_all(dir: &Path, message: &str) -> Result<bool> {
    if !is_dirty(dir, true)? {
        return Ok(false);
    }
    git(dir, &["add", "-A"])?;
    git(dir, &["commit", "-q", "--no-verify", "-m", message])?;
    Ok(true)
}

/// What a folder still needs before Colmena can open it as a project.
pub fn project_state(dir: &Path) -> &'static str {
    if git(dir, &["rev-parse", "--show-toplevel"]).is_err() {
        "not_repo"
    } else if git(dir, &["rev-parse", "HEAD"]).is_err() {
        "no_commits"
    } else {
        "ready"
    }
}

/// Heavy or generated folders that must never go into the first commit.
const STARTER_IGNORE: &str = "node_modules/\n.venv/\nvenv/\n__pycache__/\ntarget/\ndist/\nbuild/\n.env\n";

/// Turns a plain folder into a repository Colmena can open: `git init` if needed and a
/// first commit with whatever the folder already holds (empty commit if nothing).
pub fn prepare_project(dir: &Path) -> Result<()> {
    if !dir.is_dir() {
        crate::bail_txt!("La carpeta {} no existe", "The folder {} does not exist", dir.display());
    }
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from);
    let canon = dir.canonicalize()?;
    if canon == Path::new("/") || home.as_deref().and_then(|h| h.canonicalize().ok()).as_deref() == Some(canon.as_path()) {
        crate::bail_txt!("No preparo la carpeta personal ni la raíz como proyecto: crea una carpeta para él", "I will not set up your home folder or the root as a project: create a folder for it");
    }
    if git(dir, &["rev-parse", "--show-toplevel"]).is_err() {
        git(dir, &["init", "-b", "main"])?;
    }
    if git(dir, &["rev-parse", "HEAD"]).is_ok() {
        return Ok(());
    }
    let top = std::path::PathBuf::from(git(dir, &["rev-parse", "--show-toplevel"])?);
    let has_files = std::fs::read_dir(&top)?
        .flatten()
        .any(|e| e.file_name() != ".git");
    let ignore = top.join(".gitignore");
    if has_files && !ignore.exists() {
        std::fs::write(&ignore, STARTER_IGNORE)?;
    }
    git(&top, &["add", "-A"])?;
    git(&top, &["commit", "--allow-empty", "-m", crate::idioma::tr("Inicio del proyecto", "Start the project")])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("colmena-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn prepares_plain_folders() {
        for (k, v) in [("GIT_AUTHOR_NAME", "T"), ("GIT_AUTHOR_EMAIL", "t@t"), ("GIT_COMMITTER_NAME", "T"), ("GIT_COMMITTER_EMAIL", "t@t")] {
            unsafe { std::env::set_var(k, v) };
        }
        let empty = tmp("empty");
        assert_eq!(project_state(&empty), "not_repo");
        prepare_project(&empty).unwrap();
        assert_eq!(project_state(&empty), "ready");
        assert!(!empty.join(".gitignore").exists());

        let full = tmp("full");
        std::fs::write(full.join("main.py"), "print(1)\n").unwrap();
        std::fs::create_dir_all(full.join("node_modules/x")).unwrap();
        std::fs::write(full.join("node_modules/x/a.js"), "").unwrap();
        prepare_project(&full).unwrap();
        let files = git(&full, &["ls-files"]).unwrap();
        assert_eq!(files, ".gitignore\nmain.py");

        let bare = tmp("nocommit");
        git(&bare, &["init"]).unwrap();
        assert_eq!(project_state(&bare), "no_commits");
        prepare_project(&bare).unwrap();
        assert_eq!(project_state(&bare), "ready");
        prepare_project(&bare).unwrap(); // idempotent

        for d in [empty, full, bare] {
            std::fs::remove_dir_all(d).unwrap();
        }
    }
}
