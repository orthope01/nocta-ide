//! The project inside Windows Sandbox: a separate disposable Windows virtual machine.
use crate::bootstrap;
use std::{fs, path::Path};

fn xml(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn quote(s: &str) -> String {
    let mut out = String::from("'");
    for c in s.chars() {
        out.push(c);
        if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201a}' | '\u{201b}') {
            out.push(c);
        }
    }
    out.push('\'');
    out
}

pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with(|c: char| c.is_ascii_digit())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn folder(host: &Path, guest: &str, read_only: bool) -> String {
    format!(
        "<MappedFolder><HostFolder>{}</HostFolder><SandboxFolder>{guest}</SandboxFolder><ReadOnly>{read_only}</ReadOnly></MappedFolder>",
        xml(&host.to_string_lossy())
    )
}

pub fn start(project: &Path, read_only: bool, network: bool, memory_mb: u32, env: &[(String, String)]) -> Result<(), String> {
    let windows = std::env::var_os("SystemRoot").ok_or("This works only on Windows")?;
    let exe = Path::new(&windows).join("System32").join("WindowsSandbox.exe");
    if !exe.exists() {
        return Err("Windows Sandbox is not enabled. It requires Windows Pro or Enterprise: \"Turn Windows features on or off\" → \"Windows Sandbox\".".into());
    }
    if !project.is_dir() {
        return Err("Project folder not found".into());
    }
    let tools = bootstrap::tools_dir().map_err(|e| e.to_string())?;
    let work = std::env::temp_dir().join("nocta-sandbox");
    fs::create_dir_all(&work).map_err(|e| e.to_string())?;

    let mut script = String::from("$env:Path = 'C:\\tools\\node;C:\\tools\\git\\cmd;C:\\tools\\ripgrep;' + $env:Path\n");
    for (name, value) in env.iter().filter(|(n, _)| valid_name(n)) {
        script.push_str(&format!("$env:{name} = {}\n", quote(value)));
    }
    script.push_str("Set-Location C:\\project\n");
    // the BOM makes Windows PowerShell read the file as UTF-8
    fs::write(work.join("setup.ps1"), format!("\u{feff}{script}")).map_err(|e| e.to_string())?;

    let onoff = if network { "Default" } else { "Disable" };
    let config = format!(
        "<Configuration><Networking>{onoff}</Networking><ClipboardRedirection>Disable</ClipboardRedirection><MemoryInMB>{}</MemoryInMB><MappedFolders>{}{}{}</MappedFolders><LogonCommand><Command>cmd /c start powershell -NoExit -ExecutionPolicy Bypass -File C:\\nocta\\setup.ps1</Command></LogonCommand></Configuration>",
        memory_mb.clamp(2048, 32768),
        folder(project, "C:\\project", read_only),
        folder(&tools, "C:\\tools", true),
        folder(&work, "C:\\nocta", true),
    );
    let file = work.join("nocta.wsb");
    fs::write(&file, config).map_err(|e| e.to_string())?;
    std::process::Command::new(exe).arg(file).spawn().map(drop).map_err(|e| e.to_string())
}
