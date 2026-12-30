//! Standalone Nocta IDE watchdog: memory, hangs, crashes.
//! The IDE starts it and talks to it over stdin/stdout lines.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
#[path = "../logfile.rs"]
mod logfile;

#[cfg(not(windows))]
fn main() {}

#[cfg(windows)]
fn main() {
    win::run();
}

#[cfg(windows)]
mod win {
    use std::{
        collections::{HashMap, HashSet, VecDeque},
        io::{BufRead, Write},
        ptr::{null, null_mut},
        sync::mpsc::{self, Receiver},
        thread,
        time::{Duration, Instant, SystemTime, UNIX_EPOCH},
    };
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE, HWND, INVALID_HANDLE_VALUE, LPARAM, WAIT_OBJECT_0},
        System::{
            Diagnostics::{
                Debug::{FormatMessageW, FORMAT_MESSAGE_FROM_HMODULE, FORMAT_MESSAGE_FROM_SYSTEM, FORMAT_MESSAGE_IGNORE_INSERTS},
                ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS},
            },
            LibraryLoader::GetModuleHandleW,
            ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX},
            SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX},
            Threading::{
                GetExitCodeProcess, GetProcessTimes, OpenProcess, TerminateProcess, WaitForSingleObject,
                PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
            },
        },
        UI::WindowsAndMessaging::{
            EnumWindows, GetWindowThreadProcessId, IsWindow, IsWindowVisible, MessageBoxW, SendMessageTimeoutW,
            MB_ICONERROR, MB_OK, MB_SETFOREGROUND, MB_TOPMOST, SMTO_ABORTIFHUNG, WM_NULL,
        },
    };

    const MB: u64 = 1024 * 1024;

    fn log(level: &str, message: &str) {
        crate::logfile::write("watchdog.log", level, message);
    }
    const TICK: Duration = Duration::from_millis(400);
    /// the window does not respond to messages
    const WINDOW_HANG: Duration = Duration::from_secs(4);
    /// the window is alive but the UI script is silent
    const SCRIPT_HANG: Duration = Duration::from_secs(10);
    /// how long to wait for the IDE to save everything
    const SAVE_WAIT: Duration = Duration::from_secs(6);
    /// exit code used when the watchdog closes the IDE itself
    const KILL_CODE: u32 = 0xE000_0001;
    const HELPERS: &[&str] = &["rust-analyzer.exe", "clangd.exe", "node.exe", "gopls.exe", "copilot-language-server.exe"];

    struct Handle(HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }
    impl Handle {
        fn open(pid: u32) -> Option<Handle> {
            let access = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE | PROCESS_TERMINATE;
            let handle = unsafe { OpenProcess(access, 0, pid) };
            (!handle.is_null()).then(|| Handle(handle))
        }
        fn exit_code(&self) -> Option<u32> {
            unsafe {
                if WaitForSingleObject(self.0, 0) != WAIT_OBJECT_0 {
                    return None;
                }
                let mut code = 0;
                (GetExitCodeProcess(self.0, &mut code) != 0).then_some(code)
            }
        }
        fn created(&self) -> u64 {
            let zero = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
            let (mut created, mut exit, mut kernel, mut user) = (zero, zero, zero, zero);
            unsafe { GetProcessTimes(self.0, &mut created, &mut exit, &mut kernel, &mut user) };
            (created.dwHighDateTime as u64) << 32 | created.dwLowDateTime as u64
        }
        fn private_bytes(&self) -> u64 {
            unsafe {
                let mut counters: PROCESS_MEMORY_COUNTERS_EX = std::mem::zeroed();
                let size = std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
                let pointer = &mut counters as *mut _ as *mut PROCESS_MEMORY_COUNTERS;
                if K32GetProcessMemoryInfo(self.0, pointer, size) == 0 {
                    return 0;
                }
                counters.PrivateUsage as u64
            }
        }
    }

    struct Member {
        pid: u32,
        parent: u32,
        name: String,
        handle: Handle,
    }

    /// All descendants of the IDE, except the watchdog and Windows Sandbox.
    fn descendants(root: u32, root_created: u64) -> Vec<Member> {
        let mut all: Vec<(u32, u32, String)> = Vec::new();
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return Vec::new();
            }
            let snapshot = Handle(snapshot);
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(snapshot.0, &mut entry);
            while more != 0 {
                let length = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..length]).to_lowercase();
                all.push((entry.th32ProcessID, entry.th32ParentProcessID, name));
                more = Process32NextW(snapshot.0, &mut entry);
            }
        }
        let own = std::process::id();
        let mut seen: HashMap<u32, u64> = HashMap::from([(root, root_created)]);
        let mut out = Vec::new();
        let mut queue = vec![root];
        while let Some(parent) = queue.pop() {
            for (pid, ppid, name) in &all {
                if *ppid != parent || *pid == own || seen.contains_key(pid) || name.starts_with("windowssandbox") {
                    continue;
                }
                let Some(handle) = Handle::open(*pid) else { continue };
                // process ids are reused: a child cannot be older than its parent
                let created = handle.created();
                if created < seen[&parent] {
                    continue;
                }
                seen.insert(*pid, created);
                queue.push(*pid);
                out.push(Member { pid: *pid, parent, name: name.clone(), handle });
            }
        }
        out
    }

    struct Windows {
        pid: u32,
        found: Vec<HWND>,
    }

    unsafe extern "system" fn collect(window: HWND, data: LPARAM) -> i32 {
        let search = &mut *(data as *mut Windows);
        let mut pid = 0;
        GetWindowThreadProcessId(window, &mut pid);
        if pid == search.pid && IsWindowVisible(window) != 0 {
            search.found.push(window);
        }
        1
    }

    fn window_responds(pid: u32) -> bool {
        let mut search = Windows { pid, found: Vec::new() };
        unsafe {
            EnumWindows(Some(collect), &mut search as *mut _ as LPARAM);
            search.found.iter().all(|&window| {
                let mut result = 0usize;
                SendMessageTimeoutW(window, WM_NULL, 0, 0, SMTO_ABORTIFHUNG, 300, &mut result) != 0 || IsWindow(window) == 0
            })
        }
    }

    #[derive(Clone, Copy)]
    struct System {
        total: u64,
        free_ram: u64,
        free_commit: u64,
    }

    fn system() -> System {
        unsafe {
            let mut status: MEMORYSTATUSEX = std::mem::zeroed();
            status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
            if GlobalMemoryStatusEx(&mut status) == 0 {
                return System { total: u64::MAX, free_ram: u64::MAX, free_commit: u64::MAX };
            }
            System { total: status.ullTotalPhys, free_ram: status.ullAvailPhys, free_commit: status.ullAvailPageFile }
        }
    }

    enum Message {
        Beat(f64),
        Saved(bool),
        Error(String),
        Bye,
    }

    fn listen() -> Receiver<Message> {
        let (send, receive) = mpsc::channel();
        thread::spawn(move || {
            for line in std::io::stdin().lock().lines() {
                let Ok(line) = line else { break };
                let (word, rest) = line.split_once(' ').unwrap_or((&line, ""));
                let message = match word {
                    "beat" => Message::Beat(rest.parse().unwrap_or(0.0)),
                    "saved" => Message::Saved(rest == "ok"),
                    "error" => Message::Error(rest.chars().take(600).collect()),
                    "bye" => Message::Bye,
                    _ => continue,
                };
                if send.send(message).is_err() {
                    break;
                }
            }
        });
        receive
    }

    /// println! panics if the pipe is gone, so writing is custom.
    fn tell(line: &str) {
        // memory reports arrive all the time, so one per minute is enough for the log
        static LAST: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
        if !line.starts_with("mem ") {
            log("warn", &format!("to IDE: {line}"));
        } else if now.saturating_sub(LAST.load(std::sync::atomic::Ordering::Relaxed)) >= 60 {
            LAST.store(now, std::sync::atomic::Ordering::Relaxed);
            log("info", &format!("memory of the whole IDE, MB: {}", &line[4..]));
        }
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "{line}");
        let _ = out.flush();
    }

    struct Fault {
        code: &'static str,
        title: &'static str,
        detail: String,
        can_save: bool,
    }

    #[derive(Default)]
    struct State {
        beat: Option<Instant>,
        heap: f64,
        errors: VecDeque<String>,
        bye: bool,
        saved: Option<bool>,
    }

    impl State {
        fn note(&mut self, text: String) {
            log("error", &format!("IDE reported: {text}"));
            if self.errors.len() == 8 {
                self.errors.pop_front();
            }
            self.errors.push_back(text);
        }
        fn take(&mut self, receive: &Receiver<Message>) {
            while let Ok(message) = receive.try_recv() {
                match message {
                    Message::Beat(heap) => {
                        self.beat = Some(Instant::now());
                        self.heap = heap;
                    }
                    Message::Saved(ok) => self.saved = Some(ok),
                    Message::Error(text) => self.note(text),
                    Message::Bye => {
                        log("info", "IDE is closing normally");
                        self.bye = true;
                    }
                }
            }
        }
    }

    pub fn run() {
        log("info", "watchdog started");
        let mut args = std::env::args().skip(1);
        let pid = match (args.next().as_deref(), args.next().and_then(|p| p.parse::<u32>().ok())) {
            (Some("--pid"), Some(pid)) => pid,
            _ => {
                message_box("Nocta Watchdog", "The watchdog is started by Nocta IDE automatically.\nPlease run Nocta IDE instead.");
                return;
            }
        };
        let Some(ide) = Handle::open(pid) else { return };
        let created = ide.created();
        let receive = listen();
        let mut state = State::default();
        let mut webviews: HashMap<u32, Handle> = HashMap::new();
        let mut last_tick = Instant::now();
        let mut window_hung: Option<Instant> = None;
        let mut memory_low: Option<Instant> = None;
        let mut last_warning: Option<Instant> = None;
        let mut last_helper_kill: Option<Instant> = None;
        let mut ticks = 0u32;

        loop {
            thread::sleep(TICK);
            // the computer slept or we were paused: old timestamps are invalid
            if last_tick.elapsed() > Duration::from_secs(3) {
                state.beat = state.beat.map(|_| Instant::now());
                window_hung = None;
                memory_low = None;
            }
            last_tick = Instant::now();
            state.take(&receive);

            if let Some(code) = ide.exit_code() {
                thread::sleep(Duration::from_millis(300));
                state.take(&receive);
                check_webviews(&mut webviews, &mut state);
                on_exit(code, &state);
                return;
            }

            let tree = descendants(pid, created);
            check_webviews(&mut webviews, &mut state);
            for member in tree.iter().filter(|m| m.name == "msedgewebview2.exe") {
                if !webviews.contains_key(&member.pid) {
                    if let Some(handle) = Handle::open(member.pid) {
                        webviews.insert(member.pid, handle);
                    }
                }
            }

            // IDE memory covers the program, WebView2 and language servers, not builds from the terminal
            let mut inside: HashSet<u32> = HashSet::new();
            for m in &tree {
                if (m.parent == pid && HELPERS.contains(&m.name.as_str())) || m.name == "msedgewebview2.exe" || inside.contains(&m.parent) {
                    inside.insert(m.pid);
                }
            }
            let used: u64 = ide.private_bytes()
                + tree.iter().filter(|m| inside.contains(&m.pid)).map(|m| m.handle.private_bytes()).sum::<u64>();
            let sys = system();
            let limit = sys.total / 10 * 6;
            let numbers = format!(
                "Nocta uses {} MB (limit {} MB). Free RAM: {} MB. Free commit: {} MB. Script heap: {:.0}%.",
                used / MB,
                limit / MB,
                sys.free_ram / MB,
                sys.free_commit / MB,
                state.heap * 100.0
            );

            ticks += 1;
            if ticks % 5 == 0 {
                tell(&format!("mem {}", used / MB));
            }

            let system_critical = sys.free_commit < 350 * MB || (sys.free_ram < 200 * MB && sys.free_commit < 1024 * MB);
            let critical = system_critical || used > limit || state.heap > 0.92;
            if critical {
                memory_low.get_or_insert_with(Instant::now);
            } else {
                memory_low = None;
            }

            let responds = window_responds(pid);
            if responds {
                window_hung = None;
            } else {
                window_hung.get_or_insert_with(Instant::now);
            }

            let script_error = state.errors.iter().rev().find(|e| {
                let e = e.to_lowercase();
                e.contains("out of memory") || e.contains("allocation failed")
            });

            let mut fault = None;
            if let Some(error) = script_error {
                fault = Some(Fault {
                    code: "NOCTA-MEM-SCRIPT",
                    title: "The interface ran out of memory",
                    detail: format!("{error}\n\n{numbers}"),
                    can_save: true,
                });
            } else if memory_low.is_some_and(|t| t.elapsed() > Duration::from_millis(1200)) {
                // first try removing only the greedy language server
                let helper = tree
                    .iter()
                    .filter(|m| m.parent == pid && HELPERS.contains(&m.name.as_str()))
                    .map(|m| (m, m.handle.private_bytes()))
                    .max_by_key(|(_, bytes)| *bytes)
                    .filter(|(_, bytes)| *bytes > used / 10 * 4);
                let may_kill = last_helper_kill.map_or(true, |t| t.elapsed() > Duration::from_secs(60));
                match helper {
                    Some((member, bytes)) if may_kill && state.heap <= 0.92 => {
                        tell("save NOCTA-MEM-HELPER");
                        unsafe { TerminateProcess(member.handle.0, KILL_CODE) };
                        state.note(format!("watchdog stopped {} ({} MB) to free memory", member.name, bytes / MB));
                        tell(&format!("note Watchdog: {} stopped, it used {} MB", member.name, bytes / MB));
                        last_helper_kill = Some(Instant::now());
                        memory_low = None;
                    }
                    _ => {
                        let (code, title) = if state.heap > 0.92 {
                            ("NOCTA-MEM-SCRIPT", "The interface is almost out of memory")
                        } else if used > limit {
                            ("NOCTA-MEM-IDE", "Nocta IDE uses too much memory")
                        } else {
                            ("NOCTA-MEM-SYSTEM", "Windows is running out of memory")
                        };
                        fault = Some(Fault { code, title, detail: numbers.clone(), can_save: true });
                    }
                }
            } else if window_hung.is_some_and(|t| t.elapsed() >= WINDOW_HANG) {
                fault = Some(Fault {
                    code: "NOCTA-HANG-WINDOW",
                    title: "The program window stopped responding",
                    detail: format!("No answer to window messages for {} s.\n\n{numbers}", WINDOW_HANG.as_secs()),
                    can_save: false,
                });
            } else if responds && state.beat.is_some_and(|t| t.elapsed() >= SCRIPT_HANG) {
                fault = Some(Fault {
                    code: "NOCTA-HANG-SCRIPT",
                    title: "The interface stopped responding",
                    detail: format!("No heartbeat from the editor for {} s.\n\n{numbers}", SCRIPT_HANG.as_secs()),
                    can_save: false,
                });
            }

            if let Some(fault) = fault {
                emergency(fault, &ide, pid, created, &mut state, &receive);
                return;
            }

            let warning = sys.free_commit < 1024 * MB || sys.free_ram < 350 * MB || used > limit / 10 * 8 || state.heap > 0.8;
            if warning && last_warning.map_or(true, |t| t.elapsed() > Duration::from_secs(60)) {
                last_warning = Some(Instant::now());
                tell("save NOCTA-MEM-WARNING");
            }
        }
    }

    fn check_webviews(webviews: &mut HashMap<u32, Handle>, state: &mut State) {
        webviews.retain(|_, handle| match handle.exit_code() {
            None => true,
            Some(code) => {
                if code != 0 && code != KILL_CODE {
                    state.note(format!("WebView2 process exited with code 0x{code:08X}: {}", explain(code)));
                }
                false
            }
        });
    }

    fn emergency(fault: Fault, ide: &Handle, pid: u32, created: u64, state: &mut State, receive: &Receiver<Message>) {
        let mut saved = None;
        if fault.can_save {
            state.saved = None;
            tell(&format!("save {}", fault.code));
            let start = Instant::now();
            while start.elapsed() < SAVE_WAIT && state.saved.is_none() && ide.exit_code().is_none() {
                thread::sleep(Duration::from_millis(50));
                state.take(receive);
            }
            saved = state.saved;
        }
        let tree = descendants(pid, created);
        for member in tree.iter().rev() {
            unsafe { TerminateProcess(member.handle.0, KILL_CODE) };
        }
        unsafe {
            TerminateProcess(ide.0, KILL_CODE);
            WaitForSingleObject(ide.0, 3000);
        }
        let saving = match saved {
            Some(true) => "All open files were saved before closing.",
            Some(false) => "Some files could not be saved. Recovery copies will be offered on the next start.",
            None => "The program could not save in time. Recovery copies of unsaved files will be offered on the next start.",
        };
        report(fault.code, fault.title, &fault.detail, saving, state);
    }

    fn on_exit(code: u32, state: &State) {
        // normal exit, Ctrl+C, sign-out
        if state.bye || code == 0 || code == 0xC000_013A || code == 0x4001_0004 {
            return;
        }
        // code 1 without errors: ended from Task Manager
        if code == 1 && state.errors.is_empty() {
            return;
        }
        let (name, title) = match code {
            101 => ("NOCTA-PANIC", "The program core crashed"),
            0xC000_0017 | 0xC000_012D => ("NOCTA-MEM-CRASH", "The program crashed because memory ran out"),
            _ => ("NOCTA-CRASH", "Nocta IDE crashed"),
        };
        let detail = format!("Exit code 0x{code:08X} ({code}): {}", explain(code));
        report(name, title, &detail, "Recovery copies of unsaved files will be offered on the next start.", state);
    }

    /// The code description comes from Windows itself.
    fn explain(code: u32) -> String {
        let known = match code {
            101 => Some("unhandled Rust panic"),
            0xC000_0005 => Some("access violation"),
            0xC000_00FD => Some("stack overflow"),
            0xC000_0409 => Some("fail fast, the process aborted itself"),
            0xC000_0374 => Some("heap corruption"),
            0x8000_0003 => Some("breakpoint or failed assertion"),
            0xE000_0008 => Some("Chromium ran out of memory"),
            _ => None,
        };
        if let Some(text) = known {
            return text.into();
        }
        let ntdll: Vec<u16> = "ntdll.dll\0".encode_utf16().collect();
        let mut buffer = [0u16; 512];
        let length = unsafe {
            FormatMessageW(
                FORMAT_MESSAGE_FROM_HMODULE | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS,
                GetModuleHandleW(ntdll.as_ptr()) as *const _,
                code,
                0x0409,
                buffer.as_mut_ptr(),
                buffer.len() as u32,
                null(),
            )
        };
        let text = String::from_utf16_lossy(&buffer[..length as usize]);
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if text.is_empty() { "no description from Windows".into() } else { text }
    }

    fn report(code: &str, title: &str, detail: &str, saving: &str, state: &State) {
        let mut text = format!("{title}.\n\nError code: {code}\n{detail}\n\n{saving}");
        if !state.errors.is_empty() {
            text.push_str("\n\nLast errors:");
            for error in state.errors.iter().rev().take(4) {
                text.push_str("\n• ");
                text.extend(error.chars().take(300));
            }
        }
        if let Some(base) = std::env::var_os("LOCALAPPDATA") {
            let dir = std::path::PathBuf::from(base).join("Nocta").join("crash");
            let time = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
            let file = dir.join(format!("report-{time}.log"));
            let all: Vec<&str> = state.errors.iter().map(String::as_str).collect();
            if std::fs::create_dir_all(&dir).is_ok()
                && std::fs::write(&file, format!("{text}\n\nFull log:\n{}\n", all.join("\n"))).is_ok()
            {
                text.push_str(&format!("\n\nReport: {}", file.display()));
            }
        }
        log("error", &text);
        message_box("Nocta Watchdog", &text);
    }

    fn message_box(title: &str, text: &str) {
        let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
        unsafe {
            MessageBoxW(null_mut(), wide(text).as_ptr(), wide(title).as_ptr(), MB_OK | MB_ICONERROR | MB_SETFOREGROUND | MB_TOPMOST);
        }
    }
}
