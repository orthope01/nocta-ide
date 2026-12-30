//! The settings folder next to the exe: settings, custom styles, session, plugins.
use crate::{files, logfile};
use serde_json::{Map, Value};
use std::{collections::HashMap, fs, path::PathBuf};


/// Next to the exe; if not writable, then in LOCALAPPDATA.
pub fn dir() -> Result<PathBuf, String> {
    let beside = std::env::current_exe().map_err(|e| e.to_string())?.parent().ok_or("Executable folder not found")?.join("settings");
    let probe = beside.join(".write");
    if fs::create_dir_all(&beside).is_ok() && fs::write(&probe, "").is_ok() {
        let _ = fs::remove_file(probe);
        return Ok(beside);
    }
    let base = std::env::var_os("LOCALAPPDATA").ok_or("LOCALAPPDATA is not set")?;
    let local = PathBuf::from(base).join("Nocta").join("settings");
    fs::create_dir_all(&local).map_err(|e| e.to_string())?;
    Ok(local)
}

fn file(name: &str) -> Result<PathBuf, String> {
    // any plain .json or .css file inside the settings folder, never a path
    let plain = !name.starts_with('.') && !name.contains(['/', '\\', ':']);
    if !plain || !(name.ends_with(".json") || name.ends_with(".css")) {
        return Err("Unknown settings file".into());
    }
    Ok(dir()?.join(name))
}

#[tauri::command(async)]
pub fn config_read(name: String) -> Result<Option<String>, String> {
    Ok(fs::read_to_string(file(&name)?).ok())
}

#[tauri::command(async)]
pub fn config_write(name: String, text: String) -> Result<(), String> {
    let result = file(&name).and_then(|path| files::write(&path, text.as_bytes()));
    match &result {
        Ok(()) => logfile::write("nocta.log", "info", &format!("saved {name}")),
        Err(e) => logfile::write("nocta.log", "error", &format!("could not save {name}: {e}")),
    }
    result
}

#[tauri::command(async)]
pub fn config_dir() -> Result<String, String> {
    Ok(dir()?.display().to_string())
}

const LANGUAGES: &[&str] = &["en", "ru", "zh", "ja"];

/// Copies the bundled translations to settings/locales on first run and returns the files from there.
/// User edits are kept and keys added by an update are appended. A broken file is left untouched.
#[tauri::command(async)]
pub fn locale_sync(defaults: HashMap<String, Map<String, Value>>) -> Result<HashMap<String, Map<String, Value>>, String> {
    let folder = dir()?.join("locales");
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let mut result = HashMap::new();
    for (language, bundled) in defaults {
        if !LANGUAGES.contains(&language.as_str()) {
            continue;
        }
        let path = folder.join(format!("{language}.json"));
        let (mut table, mut changed) = match fs::read_to_string(&path) {
            Ok(text) => match serde_json::from_str::<Map<String, Value>>(text.trim_start_matches('\u{feff}')) {
                Ok(table) => (table, false),
                Err(_) => continue,
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (Map::new(), true),
            Err(_) => continue,
        };
        for (key, value) in bundled {
            if !table.contains_key(&key) {
                table.insert(key, value);
                changed = true;
            }
        }
        if changed {
            let text = serde_json::to_string_pretty(&table).map_err(|e| e.to_string())?;
            files::write(&path, text.as_bytes())?;
        }
        result.insert(language, table);
    }
    Ok(result)
}
