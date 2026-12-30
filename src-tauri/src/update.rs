//! Downloads the installer of the latest GitHub release, checks its SHA-256 and runs it.
use anyhow::{Context, Result};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::AppHandle;

fn download(repo: &str) -> Result<std::path::PathBuf> {
    let http = reqwest::blocking::Client::builder().user_agent("Nocta-IDE").timeout(std::time::Duration::from_secs(600)).build()?;
    let release: Value = serde_json::from_slice(
        &http.get(format!("https://api.github.com/repos/{repo}/releases/latest")).send()?.error_for_status()?.bytes()?,
    )?;
    let asset = release["assets"].as_array().context("no assets")?.iter()
        .find(|a| a["name"].as_str().is_some_and(|n| n.ends_with("-setup.exe")))
        .context("the release has no installer")?;
    let hash = asset["digest"].as_str().and_then(|d| d.strip_prefix("sha256:")).context("no checksum")?;
    let url = asset["browser_download_url"].as_str().context("no url")?;
    let bytes = http.get(url).send()?.error_for_status()?.bytes()?;
    let actual: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    anyhow::ensure!(actual == hash, "checksum mismatch");
    let path = std::env::temp_dir().join("nocta-update-setup.exe");
    std::fs::write(&path, &bytes)?;
    Ok(path)
}

#[tauri::command]
pub async fn install_update(app: AppHandle, repo: String) -> Result<(), String> {
    let path = tauri::async_runtime::spawn_blocking(move || download(&repo).map_err(|e| format!("{e:#}")))
        .await.map_err(|e| e.to_string())??;
    std::process::Command::new(path).spawn().map_err(|e| e.to_string())?;
    app.exit(0);
    Ok(())
}
