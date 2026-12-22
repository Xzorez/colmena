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

/// Runs `merge` again without the untracked files that only repeat what `branch` brings: identical copies,
/// and Godot's generated *.import files (the delivered version wins). None if there is nothing to put aside.
/// If the merge still fails, everything goes back to its place. Any other local file is left alone.
pub fn with_duplicates_aside<T>(project: &Path, branch: &str, merge: impl Fn() -> Result<T>) -> Option<Result<T>> {
    let list = git(project, &["ls-files", "--others", "--exclude-standard", "-z"]).ok()?;
    let aside = project.join(".colmena/run/apartados").join(uuid::Uuid::new_v4().to_string());
    let mut moved: Vec<(std::path::PathBuf, std::path::PathBuf)> = vec![];
    for f in list.split('\0').filter(|f| !f.is_empty()) {
        let Ok(theirs) = git(project, &["rev-parse", "--verify", "--quiet", &format!("{branch}:{f}")]) else { continue };
        let same = git(project, &["hash-object", "--", f]).is_ok_and(|ours| ours.trim() == theirs.trim());
        if !same && !f.ends_with(".import") {
            continue;
        }
        let (from, to) = (project.join(f), aside.join(f));
        if to.parent().is_some_and(|d| std::fs::create_dir_all(d).is_ok()) && std::fs::rename(&from, &to).is_ok() {
            moved.push((from, to));
        }
    }
    if moved.is_empty() {
        return None;
    }
    let result = merge();
    if result.is_err() {
        for (from, to) in &moved {
            if !from.exists() {
                let _ = std::fs::rename(to, from);
            }
        }
    }
    Some(result)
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
    fn repeated_untracked_files_do_not_block_a_merge() {
        for (k, v) in [("GIT_AUTHOR_NAME", "T"), ("GIT_AUTHOR_EMAIL", "t@t"), ("GIT_COMMITTER_NAME", "T"), ("GIT_COMMITTER_EMAIL", "t@t")] {
            unsafe { std::env::set_var(k, v) };
        }
        let d = tmp("aside");
        let write = |f: &str, t: &str| std::fs::write(d.join(f), t).unwrap();
        let read = |f: &str| std::fs::read_to_string(d.join(f)).unwrap();
        git(&d, &["init", "-b", "main"]).unwrap();
        std::fs::write(d.join(".git/info/exclude"), ".colmena/\n").unwrap();
        git(&d, &["commit", "--allow-empty", "-m", "a"]).unwrap();
        git(&d, &["checkout", "-b", "entrega"]).unwrap();
        write("año nuevo.png.import", "igual");
        write("b.import", "suyo");
        write("notas.txt", "suyas");
        git(&d, &["add", "-A"]).unwrap();
        git(&d, &["commit", "-m", "b"]).unwrap();
        git(&d, &["checkout", "main"]).unwrap();
        let merge = || git(&d, &["merge", "--no-ff", "--no-edit", "entrega"]);

        write("año nuevo.png.import", "igual");
        write("b.import", "generado aquí");
        write("notas.txt", "mías");
        // The user's own file still blocks the merge, and nothing is lost.
        assert!(merge().is_err());
        assert!(with_duplicates_aside(&d, "entrega", merge).unwrap().is_err());
        assert_eq!((read("notas.txt"), read("b.import"), read("año nuevo.png.import")), ("mías".into(), "generado aquí".into(), "igual".into()));

        std::fs::remove_file(d.join("notas.txt")).unwrap();
        assert!(with_duplicates_aside(&d, "entrega", merge).unwrap().is_ok());
        assert_eq!((read("notas.txt"), read("b.import")), ("suyas".into(), "suyo".into()));
        assert!(with_duplicates_aside(&d, "entrega", merge).is_none());
        let _ = std::fs::remove_dir_all(&d);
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
