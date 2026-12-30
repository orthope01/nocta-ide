//! Dependencies declared in project files.
use serde::Serialize;
use std::{fs, path::Path};

#[derive(Serialize)]
pub struct Manifest {
    kind: &'static str,
    deps: Vec<(String, String)>,
}

fn read(root: &Path, name: &str) -> Option<String> {
    fs::read_to_string(root.join(name)).ok().map(|s| s.trim_start_matches('\u{feff}').to_string())
}

pub fn list(root: &Path) -> Vec<Manifest> {
    let mut out = Vec::new();
    if let Some(text) = read(root, "package.json") {
        let json: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
        let deps = ["dependencies", "devDependencies"]
            .iter()
            .filter_map(|k| json[*k].as_object())
            .flatten()
            .map(|(n, v)| (n.clone(), v.as_str().unwrap_or("").to_string()))
            .collect();
        out.push(Manifest { kind: "npm", deps });
    }
    if let Some(text) = read(root, "Cargo.toml") {
        let table: toml::Table = text.parse().unwrap_or_default();
        let deps = table
            .get("dependencies")
            .and_then(|d| d.as_table())
            .map(|d| {
                d.iter()
                    .map(|(n, v)| {
                        let version = v.as_str().or_else(|| v.get("version").and_then(|v| v.as_str()));
                        (n.clone(), version.unwrap_or("").to_string())
                    })
                    .collect()
            })
            .unwrap_or_default();
        out.push(Manifest { kind: "cargo", deps });
    }
    let requirements = read(root, "requirements.txt");
    if requirements.is_some() || root.join("pyproject.toml").exists() || root.join(".venv").is_dir() {
        let deps = requirements
            .unwrap_or_default()
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with('-'))
            .map(|l| {
                let at = l.find(|c: char| "<>=!~; [".contains(c)).unwrap_or(l.len());
                (l[..at].to_string(), l[at..].trim().to_string())
            })
            .collect();
        out.push(Manifest { kind: "pip", deps });
    }
    out
}
