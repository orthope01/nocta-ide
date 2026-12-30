use anyhow::{anyhow, bail, Context, Result};
use reqwest::{blocking::Client, header, StatusCode};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    thread,
    time::Duration,
};

enum Source {
    /// repository, start and end of the file name in the latest release
    GitHub(&'static str, &'static str, &'static str),
    NodeLts,
    /// npm package and its short name; installed after Node
    Npm(&'static str),
}

/// What must be present in tools/. A new tool is added with one line.
const TOOLS: &[(&str, Source)] = &[
    ("node", Source::NodeLts),
    ("git", Source::GitHub("git-for-windows/git", "MinGit-", "-64-bit.zip")),
    ("ripgrep", Source::GitHub("BurntSushi/ripgrep", "ripgrep-", "x86_64-pc-windows-msvc.zip")),
    ("rust-analyzer", Source::GitHub("rust-lang/rust-analyzer", "rust-analyzer-", "x86_64-pc-windows-msvc.zip")),
    ("clangd", Source::GitHub("clangd/clangd", "clangd-windows-", ".zip")),
    ("python", Source::GitHub("astral-sh/python-build-standalone", "cpython-3.13.", "x86_64-pc-windows-msvc-install_only_stripped.tar.gz")),
    ("llvm-mingw", Source::GitHub("mstorsjo/llvm-mingw", "llvm-mingw-", "-ucrt-x86_64.zip")),
    ("pyright", Source::Npm("pyright")),
    ("copilot", Source::Npm("@github/copilot-language-server")),
];

const ATTEMPTS: u32 = 3;

/// Fallback links for Git: a specific version with a known checksum.
/// The second address is a mirror; it cannot swap the file, the checksum is verified.
const GIT_SHA256: &str = "e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28";
const GIT_PINNED: &[&str] = &[
    "https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip",
    "https://registry.npmmirror.com/-/binary/git-for-windows/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip",
];

/// Startup download and panel buttons must not write to tools/ at the same time.
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Clone)]
pub struct Progress {
    name: &'static str,
    /// one-based number among the items being installed
    index: usize,
    count: usize,
    /// overall progress from 0 to 1
    total: f64,
    done: u64,
    size: u64,
    stage: &'static str,
}

/// What is happening with a single tool.
struct Step {
    part: f64,
    done: u64,
    size: u64,
    stage: &'static str,
}

fn step(part: f64, stage: &'static str) -> Step {
    Step { part, done: 0, size: 0, stage }
}

/// Next to the exe; if not writable (Program Files), then in LOCALAPPDATA.
pub fn tools_dir() -> Result<PathBuf> {
    let beside = std::env::current_exe()?.parent().context("no exe dir")?.join("tools");
    let probe = beside.join(".write");
    if fs::create_dir_all(&beside).is_ok() && fs::write(&probe, "").is_ok() {
        let _ = fs::remove_file(probe);
        return Ok(beside);
    }
    let local = PathBuf::from(std::env::var("LOCALAPPDATA")?).join("Nocta").join("tools");
    fs::create_dir_all(&local)?;
    Ok(local)
}

/// The IDE's own tool is in place. System copies do not count.
fn ready(root: &Path, name: &str) -> bool {
    let dir = root.join(name);
    let modules = root.join("npm").join("node_modules");
    let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
    let program = match name {
        "node" => dir.join("node.exe"),
        "git" => dir.join("cmd").join("git.exe"),
        "ripgrep" => dir.join("rg.exe"),
        "rust-analyzer" => dir.join("rust-analyzer.exe"),
        "clangd" => dir.join("bin").join("clangd.exe"),
        "python" => dir.join("python.exe"),
        "llvm-mingw" => dir.join("bin").join("clang++.exe"),
        "pyright" => return modules.join("pyright").join("langserver.index.js").exists(),
        "copilot" => {
            return modules
                .join("@github")
                .join(format!("copilot-language-server-win32-{arch}"))
                .join("copilot-language-server.exe")
                .exists()
        }
        _ => return false,
    };
    // .ok is written after a complete install; antivirus may have removed the program
    dir.join(".ok").exists() && program.exists()
}

/// Which of the IDE's tools are installed.
pub fn status() -> Result<Vec<(&'static str, bool)>> {
    let root = tools_dir()?;
    Ok(TOOLS.iter().map(|(name, _)| (*name, ready(&root, name))).collect())
}

/// Installs everything missing. One failure does not cancel the rest.
pub fn run(root: &Path, progress: impl Fn(Progress)) -> Result<()> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let missing: Vec<&(&'static str, Source)> = TOOLS.iter().filter(|(name, _)| !ready(root, name)).collect();
    if missing.is_empty() {
        return Ok(());
    }
    let http = client()?;
    let count = missing.len();
    let mut failed = Vec::new();
    for (i, entry) in missing.into_iter().enumerate() {
        let name: &'static str = entry.0;
        let report = |s: Step| {
            progress(Progress {
                name,
                index: i + 1,
                count,
                total: (i as f64 + s.part) / count as f64,
                done: s.done,
                size: s.size,
                stage: s.stage,
            });
        };
        if let Err(e) = install(&http, root, name, &entry.1, &report) {
            failed.push(format!("{name}: {e:#}"));
        }
    }
    if !failed.is_empty() {
        bail!("Not installed: {}", failed.join("; "));
    }
    Ok(())
}

/// Panel button: install or update one tool.
pub fn install_one(wanted: &str, progress: impl Fn(Progress)) -> Result<()> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Some(entry) = TOOLS.iter().find(|entry| entry.0 == wanted) else { bail!("unknown tool") };
    let name: &'static str = entry.0;
    install(&client()?, &tools_dir()?, name, &entry.1, &|s: Step| {
        progress(Progress { name, index: 1, count: 1, total: s.part, done: s.done, size: s.size, stage: s.stage });
    })
}

fn client() -> Result<Client> {
    Ok(Client::builder()
        .user_agent("Nocta-IDE/0.1.0")
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(1800))
        .build()?)
}

fn install(http: &Client, root: &Path, name: &str, source: &Source, progress: &dyn Fn(Step)) -> Result<()> {
    let mut last = anyhow!("no attempts");
    for attempt in 1..=ATTEMPTS {
        let result = match source {
            Source::Npm(package) => {
                progress(step(0.1, "npm"));
                crate::proc::npm_install(package).map_err(|e| anyhow!(e)).and_then(|_| {
                    if ready(root, name) { Ok(()) } else { Err(anyhow!("npm finished but the program is missing")) }
                })
            }
            _ => install_archive(http, root, name, source, progress),
        };
        match result {
            Ok(()) => {
                progress(step(1.0, "done"));
                return Ok(());
            }
            Err(e) => last = e,
        }
        if attempt < ATTEMPTS {
            progress(step(0.0, "retry"));
            thread::sleep(Duration::from_secs(2 * attempt as u64));
        }
    }
    Err(last)
}

/// Returns (url, sha256).
fn resolve(http: &Client, source: &Source) -> Result<(String, String)> {
    let json = |url: &str| -> Result<Value> { Ok(http.get(url).send()?.error_for_status()?.json()?) };
    match source {
        Source::GitHub(repo, start, end) => {
            let fits = |n: &str| n.starts_with(start) && n.ends_with(end) && !n.contains("busybox");
            let api = || -> Result<(String, String)> {
                let release = json(&format!("https://api.github.com/repos/{repo}/releases/latest"))?;
                let asset = release["assets"].as_array().context("no assets")?.iter()
                    .find(|a| fits(a["name"].as_str().unwrap_or("")))
                    .ok_or_else(|| anyhow!("no Windows build in {repo}"))?;
                let hash = asset["digest"].as_str().and_then(|d| d.strip_prefix("sha256:")).context("no checksum")?;
                Ok((asset["browser_download_url"].as_str().context("no url")?.into(), hash.into()))
            };
            // the API allows 60 anonymous requests per hour per address, hence the release page path
            api().or_else(|first| from_page(http, repo, &fits).with_context(|| format!("api: {first:#}")))
        }
        Source::NodeLts => {
            let index = json("https://nodejs.org/dist/index.json")?;
            let version = index.as_array().context("bad index")?.iter()
                .find(|v| v["lts"].is_string())
                .and_then(|v| v["version"].as_str())
                .context("no LTS")?;
            let base = format!("https://nodejs.org/dist/{version}");
            let file = format!("node-{version}-win-x64.zip");
            let sums = http.get(format!("{base}/SHASUMS256.txt")).send()?.error_for_status()?.text()?;
            let hash = sums.lines().find(|l| l.ends_with(&file))
                .and_then(|l| l.split_whitespace().next()).context("no checksum")?;
            Ok((format!("{base}/{file}"), hash.into()))
        }
        Source::Npm(_) => bail!("npm packages have no archive"),
    }
}

/// Same release from the regular GitHub page: file link, followed by its sha256.
fn from_page(http: &Client, repo: &str, fits: &dyn Fn(&str) -> bool) -> Result<(String, String)> {
    let latest = http.get(format!("https://github.com/{repo}/releases/latest")).send()?.error_for_status()?;
    let tag = latest.url().path().split("/releases/tag/").nth(1).context("no release tag")?.to_string();
    let page = http
        .get(format!("https://github.com/{repo}/releases/expanded_assets/{tag}"))
        .send()?
        .error_for_status()?
        .text()?;
    let marker = format!("href=\"/{repo}/releases/download/");
    for block in page.split(marker.as_str()).skip(1) {
        let Some((path, rest)) = block.split_once('"') else { continue };
        if !fits(path.rsplit('/').next().unwrap_or("")) {
            continue;
        }
        let hash: String = rest.split_once("sha256:").context("no checksum")?.1
            .chars().take_while(|c| c.is_ascii_hexdigit()).collect();
        if hash.len() != 64 {
            bail!("bad checksum");
        }
        return Ok((format!("https://github.com/{repo}/releases/download/{path}"), hash));
    }
    bail!("no Windows build in {repo}")
}

/// Downloads to a file, resuming where it stopped. Returns the size.
fn download(http: &Client, url: &str, archive: &Path, progress: &dyn Fn(Step)) -> Result<u64> {
    let have = fs::metadata(archive).map_or(0, |m| m.len());
    let mut request = http.get(url);
    if have > 0 {
        request = request.header(header::RANGE, format!("bytes={have}-"));
    }
    let response = request.send()?;
    // already fully downloaded: the checksum will verify it
    if have > 0 && response.status() == StatusCode::RANGE_NOT_SATISFIABLE {
        return Ok(have);
    }
    let mut response = response.error_for_status()?;
    let resumed = response.status() == StatusCode::PARTIAL_CONTENT;
    let mut got = if resumed { have } else { 0 };
    let size = response.content_length().map_or(0, |n| n + got);
    let mut file = fs::OpenOptions::new().create(true).write(true).append(resumed).truncate(!resumed).open(archive)?;
    let mut buffer = vec![0u8; 64 * 1024];
    let mut shown = 0.0;
    loop {
        let n = response.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        file.write_all(&buffer[..n])?;
        got += n as u64;
        let part = if size > 0 { got as f64 / size as f64 * 0.9 } else { 0.0 };
        if part - shown > 0.005 {
            shown = part;
            progress(Step { part, done: got, size, stage: "download" });
        }
    }
    if size > 0 && got < size {
        bail!("download interrupted at {got} of {size} bytes");
    }
    Ok(got)
}

fn checksum(path: &Path) -> Result<String> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
    }
    Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Antivirus often locks freshly extracted files, hence several attempts.
fn rename(from: &Path, to: &Path) -> Result<()> {
    for _ in 0..20 {
        if fs::rename(from, to).is_ok() {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(500));
    }
    fs::rename(from, to).with_context(|| format!("cannot move {} to {}", from.display(), to.display()))
}

/// Downloads from one link and verifies the checksum.
fn fetch(http: &Client, root: &Path, name: &str, url: &str, expected: &str, progress: &dyn Fn(Step)) -> Result<(PathBuf, u64)> {
    // the name depends on the checksum: a part of an old version cannot mix with a new one
    let archive = root.join(format!("{name}-{}.zip.part", expected.get(..12).context("bad checksum")?));
    let size = download(http, url, &archive, progress)?;
    if !checksum(&archive)?.eq_ignore_ascii_case(expected) {
        fs::remove_file(&archive)?;
        bail!("checksum mismatch");
    }
    Ok((archive, size))
}

fn install_archive(http: &Client, root: &Path, name: &str, source: &Source, progress: &dyn Fn(Step)) -> Result<()> {
    progress(step(0.0, "search"));
    let mut candidates = Vec::new();
    let mut errors = Vec::new();
    match resolve(http, source) {
        Ok(found) => candidates.push(found),
        Err(e) => errors.push(format!("{e:#}")),
    }
    if name == "git" {
        candidates.extend(GIT_PINNED.iter().map(|url| (url.to_string(), GIT_SHA256.to_string())));
    }
    let mut got = None;
    for (url, expected) in candidates {
        match fetch(http, root, name, &url, &expected, progress) {
            Ok((archive, size)) => {
                got = Some((url, archive, size));
                break;
            }
            Err(e) => errors.push(format!("{url}: {e:#}")),
        }
    }
    let Some((url, archive, size)) = got else { bail!("{}", errors.join(" | ")) };
    progress(Step { part: 0.92, done: size, size, stage: "unpack" });
    let temp = root.join(format!("{name}.partial"));
    let target = root.join(name);
    let _ = fs::remove_dir_all(&temp);
    if target.exists() {
        fs::remove_dir_all(&target).with_context(|| format!("{name} is in use, close it and try again"))?;
    }
    if url.ends_with(".tar.gz") {
        // tar ships with Windows 10 and later
        fs::create_dir_all(&temp)?;
        let tar = Path::new(&std::env::var("SystemRoot")?).join("System32").join("tar.exe");
        let status = crate::proc::hidden(&tar).arg("-xf").arg(&archive).arg("-C").arg(&temp).status()?;
        if !status.success() {
            bail!("tar failed");
        }
    } else {
        zip::ZipArchive::new(fs::File::open(&archive)?)?.extract(&temp)?;
    }
    // if the archive has a single root folder, lift its contents
    let entries: Vec<_> = fs::read_dir(&temp)?.collect::<std::io::Result<_>>()?;
    if entries.len() == 1 && entries[0].path().is_dir() {
        rename(&entries[0].path(), &target)?;
        fs::remove_dir(&temp)?;
    } else {
        rename(&temp, &target)?;
    }
    fs::write(target.join(".ok"), url)?;
    fs::remove_file(archive)?;
    Ok(())
}
