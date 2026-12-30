//! Package search in npm, crates.io and PyPI.
use reqwest::blocking::Client;
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

#[derive(Serialize)]
pub struct Package {
    name: String,
    version: String,
    description: String,
}

pub fn client() -> Result<Client, String> {
    Client::builder()
        .user_agent("Nocta-IDE/0.1.0")
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| e.to_string())
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or("").to_string()
}

fn package(name: &Value, version: &Value, description: &Value) -> Package {
    Package { name: text(name), version: text(version), description: text(description) }
}

pub fn search(kind: &str, query: &str) -> Result<Vec<Package>, String> {
    let http = client()?;
    let json = |request: reqwest::blocking::RequestBuilder| -> Result<Value, String> {
        request.send().and_then(|r| r.error_for_status()).and_then(|r| r.json()).map_err(|e| e.to_string())
    };
    let list = |v: &Value| v.as_array().cloned().unwrap_or_default();
    Ok(match kind {
        "npm" => {
            let v = json(http.get("https://registry.npmjs.org/-/v1/search").query(&[("text", query), ("size", "25")]))?;
            list(&v["objects"]).iter().map(|o| package(&o["package"]["name"], &o["package"]["version"], &o["package"]["description"])).collect()
        }
        "cargo" => {
            let v = json(http.get("https://crates.io/api/v1/crates").query(&[("q", query), ("per_page", "25")]))?;
            list(&v["crates"]).iter().map(|c| package(&c["name"], &c["max_version"], &c["description"])).collect()
        }
        // PyPI has no keyword search, only exact names
        "pip" => {
            if !query.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) {
                return Ok(Vec::new());
            }
            let response = http.get(format!("https://pypi.org/pypi/{query}/json")).send().map_err(|e| e.to_string())?;
            if response.status() == reqwest::StatusCode::NOT_FOUND {
                return Ok(Vec::new());
            }
            let v: Value = response.error_for_status().and_then(|r| r.json()).map_err(|e| e.to_string())?;
            vec![package(&v["info"]["name"], &v["info"]["version"], &v["info"]["summary"])]
        }
        _ => return Err("Unknown registry".into()),
    })
}
