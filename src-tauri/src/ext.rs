//! VSIX extensions: Open VSX catalog, install, reading extension files.
use crate::net;
use serde::Serialize;
use serde_json::Value;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const MAX_VSIX: u64 = 300 * 1024 * 1024;

#[derive(Serialize)]
pub struct Installed {
    id: String,
    manifest: Value,
    /// %key% style translation strings
    nls: Value,
}

fn root() -> Result<PathBuf, String> {
    let base = std::env::var_os("LOCALAPPDATA").or_else(|| std::env::var_os("HOME")).ok_or("User folder not found")?;
    let dir = crate::config::dir()?.join("plugins");
    // old extensions are migrated once
    let old = PathBuf::from(base).join("Nocta").join("extensions");
    if !dir.exists() && old.is_dir() {
        let _ = std::fs::rename(&old, &dir);
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn safe_part(s: &str) -> bool {
    !s.is_empty() && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

fn dir_of(id: &str) -> Result<PathBuf, String> {
    if !safe_part(id) {
        return Err("Bad extension name".into());
    }
    Ok(root()?.join(id))
}

fn json_file(path: &Path) -> Option<Value> {
    serde_json::from_str(fs::read_to_string(path).ok()?.trim_start_matches('\u{feff}')).ok()
}

/// Without a query the catalog returns the most downloaded.
pub fn search(query: &str, category: &str, offset: u32) -> Result<Value, String> {
    let offset = offset.to_string();
    let mut params = vec![("size", "30"), ("offset", offset.as_str()), ("sortBy", "downloadCount"), ("sortOrder", "desc")];
    if !query.is_empty() {
        params.push(("query", query));
    }
    if !category.is_empty() {
        params.push(("category", category));
    }
    net::client()?
        .get("https://open-vsx.org/api/-/search")
        .query(&params)
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.json())
        .map_err(|e| e.to_string())
}

/// Details of one extension by its "publisher.name".
pub fn info(id: &str) -> Result<Value, String> {
    let ok = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) && !s.starts_with('.');
    let (publisher, name) = id.split_once('.').filter(|(p, n)| ok(p) && ok(n)).ok_or("Invalid extension name")?;
    net::client()?
        .get(format!("https://open-vsx.org/api/{publisher}/{name}"))
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.json())
        .map_err(|e| e.to_string())
}

pub fn install_url(url: &str) -> Result<(), String> {
    if !url.starts_with("https://open-vsx.org/") {
        return Err("Downloads are allowed only from open-vsx.org".into());
    }
    let response = net::client()?.get(url).send().and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
    let temp = root()?.join(".download.vsix");
    let mut file = fs::File::create(&temp).map_err(|e| e.to_string())?;
    std::io::copy(&mut response.take(MAX_VSIX), &mut file).map_err(|e| e.to_string())?;
    drop(file);
    let result = install_file(&temp);
    let _ = fs::remove_file(temp);
    result
}

pub fn install_file(vsix: &Path) -> Result<(), String> {
    let temp = root()?.join(".unpack");
    let _ = fs::remove_dir_all(&temp);
    let file = fs::File::open(vsix).map_err(|e| e.to_string())?;
    // extract does not let files escape the target folder
    zip::ZipArchive::new(file).and_then(|mut z| z.extract(&temp)).map_err(|e| e.to_string())?;
    let result = (|| {
        let inner = temp.join("extension");
        let manifest = json_file(&inner.join("package.json")).ok_or("The archive has no extension/package.json")?;
        let id = format!("{}.{}", manifest["publisher"].as_str().unwrap_or(""), manifest["name"].as_str().unwrap_or(""));
        let target = dir_of(&id)?;
        let _ = fs::remove_dir_all(&target);
        fs::rename(inner, target).map_err(|e| e.to_string())
    })();
    let _ = fs::remove_dir_all(temp);
    result
}

pub fn list() -> Result<Vec<Installed>, String> {
    let mut out = Vec::new();
    for entry in fs::read_dir(root()?).map_err(|e| e.to_string())?.flatten() {
        let id = entry.file_name().to_string_lossy().into_owned();
        if !safe_part(&id) {
            continue;
        }
        let Some(manifest) = json_file(&entry.path().join("package.json")) else { continue };
        let nls = json_file(&entry.path().join("package.nls.json")).unwrap_or(Value::Null);
        out.push(Installed { id, manifest, nls });
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(out)
}

pub fn read(id: &str, relative: &str) -> Result<String, String> {
    let base = dir_of(id)?.canonicalize().map_err(|e| e.to_string())?;
    let path = base.join(relative).canonicalize().map_err(|e| e.to_string())?;
    if !path.starts_with(&base) {
        return Err("Path is outside the extension".into());
    }
    fs::read_to_string(path).map(|s| s.trim_start_matches('\u{feff}').to_string()).map_err(|e| e.to_string())
}

pub fn remove(id: &str) -> Result<(), String> {
    fs::remove_dir_all(dir_of(id)?).map_err(|e| e.to_string())
}
