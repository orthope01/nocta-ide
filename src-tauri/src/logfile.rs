//! Plain text logs in settings/logs, shared by the IDE and the watchdog. A log grows up to 10 MB, then it is packed
//! into a zip next to it: Explorer opens it with a double click and the text inside stays readable.
use std::{fs, io::Write, path::PathBuf, time::{SystemTime, UNIX_EPOCH}};

const LIMIT: u64 = 10 * 1024 * 1024;
const KEEP: usize = 10;
static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub fn dir() -> Option<PathBuf> {
    let beside = std::env::current_exe().ok()?.parent()?.join("settings").join("logs");
    if fs::create_dir_all(&beside).is_ok() && fs::OpenOptions::new().create(true).append(true).open(beside.join("nocta.log")).is_ok() {
        return Some(beside);
    }
    let local = PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("Nocta").join("settings").join("logs");
    fs::create_dir_all(&local).ok()?;
    Some(local)
}

/// UTC time as "2026-12-30 14:05:09", without a date library.
fn stamp() -> String {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs()) as i64;
    let z = secs / 86_400 + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    let t = secs % 86_400;
    format!("{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}", t / 3600, t / 60 % 60, t % 60)
}

/// Packs a full log into <name>-<time>.zip and removes the oldest archives.
fn archive(path: &std::path::Path) -> std::io::Result<()> {
    let name = path.file_stem().and_then(|n| n.to_str()).unwrap_or("nocta");
    let folder = path.parent().unwrap_or(std::path::Path::new("."));
    let time = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let target = folder.join(format!("{name}-{time}.zip"));
    let mut zip = zip::ZipWriter::new(fs::File::create(&target)?);
    zip.start_file(format!("{name}-{time}.log"), zip::write::SimpleFileOptions::default())?;
    std::io::copy(&mut fs::File::open(path)?, &mut zip)?;
    zip.finish()?;
    // the log is removed only after the archive is complete
    fs::remove_file(path)?;
    let prefix = format!("{name}-");
    let mut old: Vec<PathBuf> = fs::read_dir(folder)?
        .filter_map(|e| Some(e.ok()?.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "zip"))
        .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(&prefix)))
        .collect();
    old.sort();
    for extra in old.iter().rev().skip(KEEP) {
        let _ = fs::remove_file(extra);
    }
    Ok(())
}

/// Appends one line. Logging must never break the program, so errors are ignored.
pub fn write(file: &str, level: &str, message: &str) {
    let Some(path) = dir().map(|d| d.join(file)) else { return };
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if fs::metadata(&path).map(|m| m.len() >= LIMIT).unwrap_or(false) {
        let _ = archive(&path);
    }
    let text: String = message.replace(['\r', '\n'], " ").chars().take(2000).collect();
    if let Ok(mut out) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(out, "{} UTC [{level}] {text}", stamp());
    }
}
