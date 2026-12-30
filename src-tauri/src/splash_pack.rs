//! Splash packs: downloaded once, then only verified against their SHA-256 manifest.
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::Path};
use tauri::ipc::Response;

type Manifest = BTreeMap<String, String>;

fn safe(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('.') && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
}

fn intact(path: &Path, hash: &str) -> bool {
    fs::read(path).map(|b| Sha256::digest(&b).iter().map(|x| format!("{x:02x}")).collect::<String>() == hash).unwrap_or(false)
}

fn install(dir: &Path, base: &str) -> anyhow::Result<usize> {
    let http = reqwest::blocking::Client::builder().timeout(std::time::Duration::from_secs(20)).build()?;
    let get = |name: &str| -> anyhow::Result<Vec<u8>> {
        Ok(http.get(format!("{base}/{name}")).send()?.error_for_status()?.bytes()?.to_vec())
    };
    let local = dir.join("manifest.json");
    // The network is needed only when there is no manifest yet or a frame is damaged.
    let text = match fs::read(&local) { Ok(t) => t, Err(_) => get("manifest.json")? };
    let manifest: Manifest = serde_json::from_slice(&text)?;
    fs::create_dir_all(dir)?;
    for (name, hash) in &manifest {
        anyhow::ensure!(safe(name), "bad file name");
        let path = dir.join(name);
        if intact(&path, hash) { continue; }
        fs::write(&path, get(name)?)?;
        anyhow::ensure!(intact(&path, hash), "checksum mismatch: {name}");
    }
    fs::write(local, text)?;
    Ok(manifest.len())
}

/// Makes sure the pack is installed and intact; returns the number of frames.
#[tauri::command]
pub async fn splash_pack(repo: String, pack: String) -> Result<usize, String> {
    if !safe(&pack) { return Err("bad pack name".into()); }
    let dir = crate::config::dir()?.join("packs").join("animations").join(&pack);
    let base = format!("https://raw.githubusercontent.com/{repo}/packs/splash-packs/{pack}");
    tauri::async_runtime::spawn_blocking(move || install(&dir, &base).map_err(|e| format!("{e:#}")))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn splash_frame(pack: String, index: usize) -> Result<Response, String> {
    if !safe(&pack) { return Err("bad pack name".into()); }
    let path = crate::config::dir()?.join("packs").join("animations").join(pack).join(format!("{index:03}.png"));
    fs::read(path).map(Response::new).map_err(|e| e.to_string())
}

fn icons(repo: &str, pack: &str) -> anyhow::Result<Vec<(String, String)>> {
    let dir = crate::config::dir().map_err(anyhow::Error::msg)?.join("packs").join("icons").join(pack);
    let http = reqwest::blocking::Client::builder().timeout(std::time::Duration::from_secs(20)).build()?;
    let get = |path: String| -> anyhow::Result<String> {
        let url = format!("https://raw.githubusercontent.com/{repo}/packs/icon-packs/{path}");
        Ok(http.get(url).send()?.error_for_status()?.text()?)
    };
    fs::create_dir_all(&dir)?;
    // once the list is saved, a complete pack needs no network
    let list = dir.join("index.json");
    let text = match fs::read_to_string(&list) { Ok(t) => t, Err(_) => get("index.json".into())? };
    let index: serde_json::Value = serde_json::from_str(&text)?;
    let mut result = Vec::new();
    for name in index["icons"].as_array().map(Vec::as_slice).unwrap_or_default().iter().filter_map(|n| n.as_str()) {
        anyhow::ensure!(safe(name), "bad icon name");
        let path = dir.join(format!("{name}.svg"));
        let svg = match fs::read_to_string(&path) {
            Ok(svg) if svg.trim_end().ends_with("</svg>") => svg,
            _ => {
                let svg = get(format!("{pack}/{name}.svg"))?;
                fs::write(&path, &svg)?;
                svg
            }
        };
        result.push((name.to_string(), svg));
    }
    fs::write(list, text)?;
    Ok(result)
}

/// Downloads an icon pack into settings/packs/icons, or reads the saved copy.
#[tauri::command]
pub async fn icon_pack(repo: String, pack: String) -> Result<Vec<(String, String)>, String> {
    if !safe(&pack) { return Err("bad pack name".into()); }
    tauri::async_runtime::spawn_blocking(move || icons(&repo, &pack).map_err(|e| format!("{e:#}")))
        .await.map_err(|e| e.to_string())?
}
