//! Link between the IDE and the nocta-watchdog.exe process.
use crate::proc;
use std::{
    io::{BufRead, BufReader, Write},
    process::{ChildStdin, Stdio},
    sync::Mutex,
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter};

static PIPE: Mutex<Option<ChildStdin>> = Mutex::new(None);

/// One line to the watchdog. try_lock: a panic handler must not wait for a lock.
pub fn send(line: &str) {
    let Ok(mut pipe) = PIPE.try_lock() else { return };
    if let Some(input) = pipe.as_mut() {
        let line = line.replace(['\r', '\n'], " ");
        let _ = writeln!(input, "{line}").and_then(|_| input.flush());
    }
}

pub fn start(app: AppHandle) {
    // Keeps Windows from replacing a hung window with a white one: the watchdog handles that
    #[cfg(windows)]
    unsafe {
        windows_sys::Win32::UI::WindowsAndMessaging::DisableProcessWindowsGhosting();
    }

    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        crate::logfile::write("nocta.log", "error", &format!("panic: {info}"));
        send(&format!("error rust {info}"));
        default(info);
    }));

    let Some(exe) = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.join("nocta-watchdog.exe"))) else { return };
    let child = proc::hidden(&exe)
        .args(["--pid", &std::process::id().to_string()])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();
    let mut child = match child {
        Ok(child) => child,
        Err(e) => return crate::logfile::write("nocta.log", "warn", &format!("watchdog not started ({}): {e}", exe.display())),
    };
    if let Ok(mut pipe) = PIPE.lock() {
        *pipe = child.stdin.take();
    }
    let Some(output) = child.stdout.take() else { return };
    let events = app.clone();
    thread::spawn(move || {
        for line in BufReader::new(output).lines() {
            let Ok(line) = line else { break };
            let (word, rest) = line.split_once(' ').unwrap_or((&line, ""));
            let event = match word {
                "save" => "wd-save",
                "mem" => "wd-mem",
                "note" => "wd-note",
                _ => continue,
            };
            let _ = events.emit_to("main", event, rest.to_string());
        }
        let _ = child.wait();
    });
    // the heartbeat starts here: the browser throttles timers in a hidden window
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(1));
        let _ = app.emit_to("main", "wd-ping", ());
    });
}

#[tauri::command(async)]
pub fn wd_beat(heap: f64) {
    send(&format!("beat {heap:.3}"));
}

#[tauri::command(async)]
pub fn wd_saved(ok: bool) {
    send(if ok { "saved ok" } else { "saved failed" });
}

#[tauri::command(async)]
pub fn wd_error(message: String) {
    send(&format!("error script {message}"));
}
