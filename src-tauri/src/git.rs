//! Git through the downloaded MinGit (or system git if none was downloaded).
use crate::bootstrap;
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Serialize)]
pub struct Change {
    path: String,
    /// previous name on rename
    old: Option<String>,
    index: char,
    work: char,
}

#[derive(Serialize)]
pub struct Status {
    root: String,
    branch: String,
    changes: Vec<Change>,
}

fn program() -> PathBuf {
    bootstrap::tools_dir()
        .ok()
        .map(|t| t.join("git").join("cmd").join("git.exe"))
        .filter(|p| p.exists())
        .unwrap_or_else(|| PathBuf::from("git"))
}

fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    let mut command = Command::new(program());
    command
        .current_dir(dir)
        .arg("--literal-pathspecs")
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let out = command.output().map_err(|e| e.to_string())?;
    if out.status.success() {
        return Ok(String::from_utf8_lossy(&out.stdout).into_owned());
    }
    let error = String::from_utf8_lossy(&out.stderr);
    let error = if error.trim().is_empty() { String::from_utf8_lossy(&out.stdout) } else { error };
    Err(error.trim().to_string())
}

/// None if the folder is not in a repository.
pub fn status(dir: &Path) -> Result<Option<Status>, String> {
    let root = match git(dir, &["rev-parse", "--show-toplevel"]) {
        Ok(out) => out.trim_end_matches(['\r', '\n']).to_string(),
        Err(e) if e.contains("not a git repository") => return Ok(None),
        Err(e) => return Err(e),
    };
    // git returns the path with forward slashes
    let root = if cfg!(windows) { root.replace('/', "\\") } else { root };
    let out = git(Path::new(&root), &["status", "--porcelain=v1", "--branch", "-z"])?;
    let mut branch = String::new();
    let mut changes = Vec::new();
    let mut entries = out.split('\0');
    while let Some(entry) = entries.next() {
        if let Some(head) = entry.strip_prefix("## ") {
            let head = head.strip_prefix("No commits yet on ").unwrap_or(head);
            branch = head.split("...").next().unwrap_or(head).to_string();
            continue;
        }
        let mut chars = entry.chars();
        let (Some(index), Some(work), Some(' ')) = (chars.next(), chars.next(), chars.next()) else { continue };
        let path = chars.as_str().to_string();
        let moved = [index, work].iter().any(|c| matches!(c, 'R' | 'C'));
        let old = if moved { entries.next().map(str::to_string) } else { None };
        changes.push(Change { path, old, index, work });
    }
    Ok(Some(Status { root, branch, changes }))
}

pub fn init(dir: &Path) -> Result<(), String> {
    git(dir, &["init"]).map(drop)
}

pub fn stage(root: &Path, paths: &[String], stage: bool) -> Result<(), String> {
    // in batches, to stay within the Windows command line length
    for chunk in paths.chunks(50) {
        let mut args = if stage { vec!["add", "-A", "--"] } else { vec!["reset", "-q", "--"] };
        args.extend(chunk.iter().map(String::as_str));
        git(root, &args)?;
    }
    Ok(())
}

pub fn commit(root: &Path, message: &str) -> Result<(), String> {
    git(root, &["commit", "-m", message]).map(drop)
}

/// Panel actions: only those in this list.
#[tauri::command(async)]
pub fn git_do(root: String, op: String, arg: String) -> Result<String, String> {
    let name = || if arg.is_empty() || arg.starts_with('-') { Err("Invalid branch name".to_string()) } else { Ok(arg.as_str()) };
    let args: Vec<&str> = match op.as_str() {
        "pull" => vec!["pull", "--ff-only"],
        "push" => vec!["push", "-u", "origin", "HEAD"],
        "diff" => vec!["diff", "--no-color", "--no-ext-diff", "HEAD"],
        "branches" => vec!["branch", "--format=%(refname:short)"],
        "switch" => vec!["switch", name()?],
        "create" => vec!["switch", "-c", name()?],
        _ => return Err("Unknown action".into()),
    };
    git(Path::new(&root), &args)
}
