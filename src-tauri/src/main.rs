#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod logfile;
mod update;
mod splash_pack;
mod bootstrap;
mod deps;
mod ext;
mod net;
mod proc;
mod sandbox;
mod files;
mod git;
mod project;
mod term;
mod recovery;
mod config;
mod sound;
mod supervisor;
use std::sync::{atomic::{AtomicU64, Ordering}, Arc, Mutex};
use std::time::Duration;
use tauri::ipc::{Channel, InvokeResponseBody};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager};

/// Messages from the interface go to the same log as the Rust side.
#[tauri::command(async)]
fn log_write(level: String, message: String) {
    let level = match level.as_str() { "error" => "error", "warn" => "warn", _ => "info" };
    logfile::write("nocta.log", level, &message);
}

#[tauri::command]
async fn bootstrap(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = bootstrap::tools_dir()?;
        let worked = std::cell::Cell::new(false);
        let result = bootstrap::run(&root, |p| {
            worked.set(true);
            let _ = app.emit("boot", p);
        });
        if let Err(e) = &result {
            let _ = std::fs::write(root.join("boot.log"), format!("{e:?}"));
            logfile::write("nocta.log", "error", &format!("tool download failed: {e:#}"));
        }
        // something may have been installed despite an error: the IDE restarts the servers
        if worked.get() {
            let _ = app.emit("boot-done", ());
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e: anyhow::Error| format!("{e:#}"))
}

// the splash is already transparent: hide it first, then open the IDE after a short pause
#[tauri::command(async)]
fn open_main(app: AppHandle) {
    let splash = app.get_webview_window("splash");
    if let Some(w) = &splash {
        let _ = w.hide();
    }
    std::thread::sleep(Duration::from_millis(150));
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
        let _ = w.eval("window.enter?.()");
    }
    if let Some(w) = splash {
        let _ = w.close();
    }
}

#[tauri::command(async)]
fn list_dir(path: PathBuf) -> Result<Vec<(bool, String, String)>, String> {
    files::list(&path)
}

#[tauri::command(async)]
fn read_file(path: PathBuf) -> Result<tauri::ipc::Response, String> {
    // bytes go directly, without JSON wrapping
    files::read(&path).map(tauri::ipc::Response::new)
}

#[tauri::command(async)]
fn write_file(path: PathBuf, text: String) -> Result<(), String> {
    files::write(&path, text.as_bytes())
}

#[derive(Default)]
struct Search(Arc<AtomicU64>);

/// Long disk and process work runs off the UI threads.
async fn blocking<T: Send + 'static>(job: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(job).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn list_files(root: PathBuf) -> Result<Vec<String>, String> {
    blocking(move || Ok(project::files(&root))).await
}

#[tauri::command]
async fn search_text(
    state: tauri::State<'_, Search>,
    root: PathBuf,
    query: String,
    case_sensitive: bool,
) -> Result<Vec<project::Hit>, String> {
    let latest = state.0.clone();
    let id = latest.fetch_add(1, Ordering::Relaxed) + 1;
    blocking(move || project::search(&root, &query, case_sensitive, &latest, id)).await
}

#[tauri::command(async)]
fn create_entry(path: PathBuf, dir: bool) -> Result<(), String> {
    files::create(&path, dir)
}

#[tauri::command(async)]
fn rename_entry(from: PathBuf, to: PathBuf) -> Result<(), String> {
    files::rename(&from, &to)
}

#[tauri::command]
async fn delete_entry(path: PathBuf) -> Result<(), String> {
    blocking(move || files::delete(&path)).await
}

#[tauri::command]
async fn git_status(root: PathBuf) -> Result<Option<git::Status>, String> {
    blocking(move || git::status(&root)).await
}

#[tauri::command]
async fn git_init(root: PathBuf) -> Result<(), String> {
    blocking(move || git::init(&root)).await
}

#[tauri::command]
async fn git_stage(root: PathBuf, paths: Vec<String>, stage: bool) -> Result<(), String> {
    blocking(move || git::stage(&root, &paths, stage)).await
}

#[tauri::command]
async fn git_commit(root: PathBuf, message: String) -> Result<(), String> {
    blocking(move || git::commit(&root, &message)).await
}

#[tauri::command(async)]
fn proc_start(
    servers: tauri::State<'_, proc::Servers>,
    id: String,
    server: String,
    cwd: PathBuf,
    on_data: Channel<String>,
) -> Result<u32, String> {
    let started = proc::start(&server, &cwd, move |message| {
        let _ = on_data.send(message);
    })?;
    servers.0.lock().map_err(|e| e.to_string())?.insert(id, started);
    Ok(std::process::id())
}

#[tauri::command(async)]
fn proc_send(servers: tauri::State<'_, proc::Servers>, id: String, message: String) -> Result<(), String> {
    proc::send(&servers, &id, &message)
}

#[tauri::command(async)]
fn proc_stop(servers: tauri::State<'_, proc::Servers>, id: String) -> Result<(), String> {
    servers.0.lock().map_err(|e| e.to_string())?.remove(&id);
    Ok(())
}

#[tauri::command]
async fn npm_install(package: String) -> Result<(), String> {
    blocking(move || proc::npm_install(&package)).await
}

#[tauri::command]
async fn install_tool(app: AppHandle, name: String) -> Result<(), String> {
    blocking(move || {
        bootstrap::install_one(&name, |p| { let _ = app.emit("boot", p); }).map_err(|e| format!("{e:#}"))
    })
    .await
}

#[tauri::command]
async fn tools_status() -> Result<Vec<(&'static str, bool)>, String> {
    blocking(|| bootstrap::status().map_err(|e| format!("{e:#}"))).await
}

/// File modification time in milliseconds: the IDE notices external edits.
#[tauri::command(async)]
fn mtimes(paths: Vec<String>) -> Vec<Option<u64>> {
    paths
        .iter()
        .map(|p| {
            let time = std::fs::metadata(p).ok()?.modified().ok()?;
            Some(time.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64)
        })
        .collect()
}

/// Opens a link in the system browser without the command line.
#[tauri::command(async)]
fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("Only https links can be opened".into());
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
        let (verb, target) = (wide("open"), wide(&url));
        let code = unsafe {
            ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), target.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL)
        };
        // values up to 32 mean an error
        if code as usize <= 32 {
            return Err(format!("The browser did not open (code {}). Address: {url}", code as usize));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    Err("Windows only".into())
}

#[tauri::command]
async fn registry_search(kind: String, query: String) -> Result<Vec<net::Package>, String> {
    blocking(move || net::search(&kind, &query)).await
}

#[tauri::command]
async fn list_deps(root: PathBuf) -> Result<Vec<deps::Manifest>, String> {
    blocking(move || Ok(deps::list(&root))).await
}

#[tauri::command]
async fn ext_info(id: String) -> Result<serde_json::Value, String> {
    blocking(move || ext::info(&id)).await
}

#[tauri::command]
async fn ext_search(query: String, category: String, offset: u32) -> Result<serde_json::Value, String> {
    blocking(move || ext::search(&query, &category, offset)).await
}

#[tauri::command]
async fn ext_install(url: String) -> Result<(), String> {
    blocking(move || ext::install_url(&url)).await
}

#[tauri::command]
async fn ext_install_file(path: PathBuf) -> Result<(), String> {
    blocking(move || ext::install_file(&path)).await
}

#[tauri::command]
async fn ext_list() -> Result<Vec<ext::Installed>, String> {
    blocking(ext::list).await
}

#[tauri::command]
async fn ext_read(id: String, path: String) -> Result<String, String> {
    blocking(move || ext::read(&id, &path)).await
}

#[tauri::command]
async fn ext_remove(id: String) -> Result<(), String> {
    blocking(move || ext::remove(&id)).await
}

#[tauri::command]
async fn sandbox_start(
    project: PathBuf,
    read_only: bool,
    network: bool,
    memory_mb: u32,
    env: Vec<(String, String)>,
) -> Result<(), String> {
    blocking(move || sandbox::start(&project, read_only, network, memory_mb, &env)).await
}

#[derive(Default)]
struct Shell(Mutex<Option<term::Term>>);

#[tauri::command(async)]
fn term_start(
    shell: tauri::State<'_, Shell>,
    cols: u16,
    rows: u16,
    cwd: Option<PathBuf>,
    env: Vec<(String, String)>,
    clean: bool,
    on_data: Channel<InvokeResponseBody>,
) -> Result<(), String> {
    // the project's virtual environment takes priority
    let venv = cwd.as_ref().map(|d| d.join(".venv").join("Scripts")).filter(|p| p.is_dir());
    let mut extra: Vec<PathBuf> = venv.into_iter().collect();
    let tools: Vec<PathBuf> = bootstrap::tools_dir()
        .map(|t| vec![t.join("node"), t.join("git").join("cmd"), t.join("ripgrep"), t.join("rust-analyzer"), t.join("clangd").join("bin"), t.join("python"), t.join("llvm-mingw").join("bin"), t.join("npm").join("node_modules").join(".bin")])
        .unwrap_or_default();
    extra.extend(tools);
    let started = term::Term::start(cols, rows, cwd, extra, env, clean, move |bytes| {
        let _ = on_data.send(InvokeResponseBody::Raw(bytes));
    })?;
    *shell.0.lock().map_err(|e| e.to_string())? = Some(started);
    Ok(())
}

#[tauri::command(async)]
fn term_write(shell: tauri::State<'_, Shell>, data: String) -> Result<(), String> {
    match shell.0.lock().map_err(|e| e.to_string())?.as_mut() {
        Some(t) => t.write(&data),
        None => Ok(()),
    }
}

#[tauri::command(async)]
fn term_resize(shell: tauri::State<'_, Shell>, cols: u16, rows: u16) -> Result<(), String> {
    match shell.0.lock().map_err(|e| e.to_string())?.as_ref() {
        Some(t) => t.resize(cols, rows),
        None => Ok(()),
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Shell::default())
        .manage(Search::default())
        .manage(proc::Servers::default())
        .invoke_handler(tauri::generate_handler![splash_pack::icon_pack, log_write, update::install_update, splash_pack::splash_pack, splash_pack::splash_frame, bootstrap, open_main, list_dir, read_file, write_file, term_start, term_write, term_resize, list_files, search_text, create_entry, rename_entry, delete_entry, git_status, git_init, git_stage, git_commit, proc_start, proc_send, proc_stop, npm_install, install_tool, tools_status, open_url, registry_search, list_deps, ext_search, ext_install, ext_install_file, ext_list, ext_read, ext_remove, sandbox_start,
            mtimes, git::git_do, config::config_read, config::config_write, config::config_dir, config::locale_sync, sound::play_startup, ext_info, supervisor::wd_beat, supervisor::wd_saved, supervisor::wd_error,
            recovery::recovery_put, recovery::recovery_drop, recovery::recovery_list])
        .setup(|app| {
            logfile::write("nocta.log", "info", concat!("Nocta ", env!("CARGO_PKG_VERSION"), " started"));
            supervisor::start(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to start Nocta")
        .run(|_, event| {
            // normal exit: nothing to report to the watchdog
            if let tauri::RunEvent::Exit = event {
                logfile::write("nocta.log", "info", "Nocta closed");
                supervisor::send("bye");
            }
        });
}
