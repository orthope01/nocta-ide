//! Backups of unsaved files: they survive crashes and forced closing.
use crate::files;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, path::PathBuf};

#[derive(Serialize, Deserialize)]
pub struct Backup {
    path: String,
    text: String,
}

fn dir() -> Result<PathBuf, String> {
    let base = std::env::var_os("LOCALAPPDATA").or_else(|| std::env::var_os("HOME")).ok_or("User folder not found")?;
    let dir = PathBuf::from(base).join("Nocta").join("recovery");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn file_of(path: &str) -> Result<PathBuf, String> {
    let name: String = Sha256::digest(path.as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect();
    Ok(dir()?.join(format!("{name}.json")))
}

#[tauri::command(async)]
pub fn recovery_put(path: String, text: String) -> Result<(), String> {
    let file = file_of(&path)?;
    let json = serde_json::to_vec(&Backup { path, text }).map_err(|e| e.to_string())?;
    files::write(&file, &json)
}

#[tauri::command(async)]
pub fn recovery_drop(path: String) -> Result<(), String> {
    let _ = fs::remove_file(file_of(&path)?);
    Ok(())
}

#[tauri::command(async)]
pub fn recovery_list() -> Result<Vec<Backup>, String> {
    Ok(fs::read_dir(dir()?)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| serde_json::from_slice(&fs::read(e.path()).ok()?).ok())
        .collect())
}
