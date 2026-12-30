//! Project walk and search: in the background, with limits, so large projects do not freeze the IDE.
use ignore::WalkBuilder;
use regex::RegexBuilder;
use serde::Serialize;
use std::{
    fs,
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
};

const MAX_FILES: usize = 100_000;
const MAX_HITS: usize = 1000;
const MAX_SEARCH_FILE: u64 = 2 * 1024 * 1024;

#[derive(Serialize)]
pub struct Hit {
    path: String,
    line: usize,
    /// column and length in UTF-16, as the editor counts them
    column: usize,
    length: usize,
    before: String,
    matched: String,
    after: String,
}

/// Project files, respecting .gitignore.
fn walk(root: &Path) -> impl Iterator<Item = ignore::DirEntry> {
    WalkBuilder::new(root)
        .hidden(false)
        .require_git(false)
        .filter_entry(|e| !matches!(e.file_name().to_str(), Some(".git" | "node_modules" | "target")))
        .build()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().map_or(false, |t| t.is_file()))
}

fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).unwrap_or(path).to_string_lossy().into_owned()
}

pub fn files(root: &Path) -> Vec<String> {
    walk(root).take(MAX_FILES).map(|e| relative(root, e.path())).collect()
}

/// `latest` grows with each new request; an outdated search stops itself.
pub fn search(root: &Path, query: &str, case_sensitive: bool, latest: &AtomicU64, id: u64) -> Result<Vec<Hit>, String> {
    let pattern = RegexBuilder::new(&regex::escape(query))
        .case_insensitive(!case_sensitive)
        .build()
        .map_err(|e| e.to_string())?;
    let mut hits = Vec::new();
    for entry in walk(root) {
        if latest.load(Ordering::Relaxed) != id {
            break;
        }
        if entry.metadata().map_or(true, |m| m.len() > MAX_SEARCH_FILE) {
            continue;
        }
        let Ok(bytes) = fs::read(entry.path()) else { continue };
        // a zero byte marks a binary file
        if bytes.contains(&0) {
            continue;
        }
        let Ok(text) = std::str::from_utf8(&bytes) else { continue };
        let path = relative(root, entry.path());
        for (number, line) in text.lines().enumerate() {
            let Some(found) = pattern.find(line) else { continue };
            let head = &line[..found.start()];
            let skip = head.chars().count().saturating_sub(30);
            hits.push(Hit {
                path: path.clone(),
                line: number + 1,
                column: head.encode_utf16().count() + 1,
                length: found.as_str().encode_utf16().count(),
                before: head.chars().skip(skip).collect::<String>().trim_start().to_string(),
                matched: found.as_str().to_string(),
                after: line[found.end()..].chars().take(120).collect(),
            });
            if hits.len() >= MAX_HITS {
                return Ok(hits);
            }
        }
    }
    Ok(hits)
}
