//! Long-running servers over stdio: LSP (Content-Length) and ACP (one message per line).
use crate::bootstrap;
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{Arc, Mutex},
    thread,
};

const MAX_MESSAGE: usize = 64 * 1024 * 1024;

pub struct Proc {
    child: Child,
    input: Arc<Mutex<ChildStdin>>,
    lines: bool,
}

impl Drop for Proc {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct Servers(pub Mutex<HashMap<String, Proc>>);

/// Console program without a popup window.
pub fn hidden(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    command
}

fn installed(path: PathBuf) -> Result<PathBuf, String> {
    if path.exists() { Ok(path) } else { Err("not-installed".into()) }
}

/// Only the servers listed here can be started.
fn command(server: &str) -> Result<(Command, bool), String> {
    let tools = bootstrap::tools_dir().map_err(|e| e.to_string())?;
    let modules = tools.join("npm").join("node_modules");
    let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
    Ok(match server {
        "dap-python" => {
            let mut c = hidden(installed(tools.join("python").join("python.exe"))?);
            c.args(["-m", "debugpy.adapter"]);
            (c, false)
        }
        "dap-lldb" => (hidden(installed(tools.join("llvm-mingw").join("bin").join("lldb-dap.exe"))?), false),
        "copilot" | "copilot-acp" => {
            let exe = modules
                .join("@github")
                .join(format!("copilot-language-server-win32-{arch}"))
                .join("copilot-language-server.exe");
            let mut c = hidden(installed(exe)?);
            let acp = server == "copilot-acp";
            c.arg(if acp { "--acp" } else { "--stdio" });
            (c, acp)
        }
        "python" => {
            let script = installed(modules.join("pyright").join("langserver.index.js"))?;
            let mut c = hidden(installed(tools.join("node").join("node.exe"))?);
            c.arg(script).arg("--stdio");
            (c, false)
        }
        "rust" => (hidden(installed(tools.join("rust-analyzer").join("rust-analyzer.exe"))?), false),
        "cpp" => (hidden(installed(tools.join("clangd").join("bin").join("clangd.exe"))?), false),
        // gopls is installed with Go and taken from PATH
        "go" => (hidden("gopls"), false),
        _ => return Err("Unknown server".into()),
    })
}

fn read_lsp(reader: &mut impl BufRead) -> Option<String> {
    let mut length = 0usize;
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header).ok()? == 0 {
            return None;
        }
        let header = header.trim();
        if header.is_empty() {
            if length > 0 { break; }
            continue;
        }
        if let Some((name, value)) = header.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                length = value.trim().parse().ok()?;
            }
        }
    }
    if length > MAX_MESSAGE {
        return None;
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).ok()?;
    String::from_utf8(body).ok()
}

fn read_line(reader: &mut impl BufRead) -> Option<String> {
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).ok()? == 0 {
            return None;
        }
        let line = line.trim();
        if !line.is_empty() {
            return Some(line.to_string());
        }
    }
}

/// `output` receives server messages; an empty string means it has exited.
pub fn start(server: &str, cwd: &Path, output: impl Fn(String) + Send + 'static) -> Result<Proc, String> {
    let (mut command, lines) = command(server)?;
    let mut child = command
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { "not-installed".to_string() } else { e.to_string() })?;
    let input = Arc::new(Mutex::new(child.stdin.take().ok_or("No stdin")?));
    let mut reader = BufReader::new(child.stdout.take().ok_or("No stdout")?);
    thread::spawn(move || {
        while let Some(message) = if lines { read_line(&mut reader) } else { read_lsp(&mut reader) } {
            output(message);
        }
        output(String::new());
    });
    Ok(Proc { child, input, lines })
}

pub fn send(servers: &Servers, id: &str, message: &str) -> Result<(), String> {
    // the shared lock is released before writing: a busy server must not stall the others
    let (input, lines) = {
        let map = servers.0.lock().map_err(|e| e.to_string())?;
        let proc = map.get(id).ok_or("Server is not running")?;
        (proc.input.clone(), proc.lines)
    };
    let mut input = input.lock().map_err(|e| e.to_string())?;
    let result = if lines {
        writeln!(input, "{message}")
    } else {
        write!(input, "Content-Length: {}\r\n\r\n{message}", message.len())
    };
    result.and_then(|_| input.flush()).map_err(|e| e.to_string())
}

/// Installs an allowed package into tools/npm using the downloaded npm.
pub fn npm_install(package: &str) -> Result<(), String> {
    if !["@github/copilot-language-server", "pyright"].contains(&package) {
        return Err("This package cannot be installed from here".into());
    }
    // two npm runs in one folder corrupt each other's install
    static NPM: Mutex<()> = Mutex::new(());
    let _guard = NPM.lock().unwrap_or_else(|e| e.into_inner());
    let tools = bootstrap::tools_dir().map_err(|e| e.to_string())?;
    let node = tools.join("node");
    let prefix = tools.join("npm");
    std::fs::create_dir_all(&prefix).map_err(|e| e.to_string())?;
    let old = std::env::var_os("PATH").unwrap_or_default();
    let path = std::env::join_paths(std::iter::once(node.clone()).chain(std::env::split_paths(&old)))
        .map_err(|e| e.to_string())?;
    let out = hidden(installed(node.join("node.exe"))?)
        .arg(node.join("node_modules").join("npm").join("bin").join("npm-cli.js"))
        .args(["install", "--no-audit", "--no-fund", "--prefix"])
        .arg(&prefix)
        .arg(format!("{package}@latest"))
        .env("PATH", path)
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}
