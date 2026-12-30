use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::{io::{Read, Write}, path::PathBuf, sync::Arc, thread};

pub struct Term {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols, rows, pixel_width: 0, pixel_height: 0 }
}

impl Term {
    /// `output` receives output chunks; an empty chunk means the shell has exited.
    pub fn start(
        cols: u16,
        rows: u16,
        cwd: Option<PathBuf>,
        extra_path: Vec<PathBuf>,
        env: Vec<(String, String)>,
        clean: bool,
        output: impl Fn(Vec<u8>) + Send + Sync + 'static,
    ) -> Result<Term, String> {
        let pair = native_pty_system().openpty(size(cols, rows)).map_err(|e| e.to_string())?;
        let shell = if cfg!(windows) {
            "powershell.exe".to_string()
        } else {
            std::env::var("SHELL").unwrap_or_else(|_| "sh".into())
        };
        let mut cmd = CommandBuilder::new(shell);
        let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" });
        if let Some(dir) = cwd.or_else(|| home.map(PathBuf::from)) {
            cmd.cwd(dir);
        }
        // "clean environment": user variables (tokens and keys) are not passed to the shell
        let old = if clean {
            cmd.env_clear();
            const KEEP: &[&str] = &[
                "SystemRoot", "windir", "SystemDrive", "ComSpec", "PATHEXT", "TEMP", "TMP", "USERPROFILE",
                "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles",
                "ProgramFiles(x86)", "PSModulePath", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE",
                "HOME", "TERM",
            ];
            for name in KEEP {
                if let Some(value) = std::env::var_os(name) {
                    cmd.env(name, value);
                }
            }
            let system = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_default());
            let basics = [system.join("System32"), system.clone(), system.join("System32").join("WindowsPowerShell").join("v1.0")];
            std::env::join_paths(basics).unwrap_or_default()
        } else {
            std::env::var_os("PATH").unwrap_or_default()
        };
        let paths = extra_path.into_iter().chain(std::env::split_paths(&old));
        if let Ok(joined) = std::env::join_paths(paths) {
            cmd.env("PATH", joined);
        }
        for (name, value) in env {
            if crate::sandbox::valid_name(&name) {
                cmd.env(name, value);
            }
        }
        let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
        let killer = child.clone_killer();
        let output = Arc::new(output);
        let on_exit = output.clone();
        thread::spawn(move || {
            let mut buf = [0u8; 8192];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 { break; }
                output(buf[..n].to_vec());
            }
        });
        thread::spawn(move || {
            let _ = child.wait();
            on_exit(Vec::new());
        });
        Ok(Term { master: pair.master, writer, killer })
    }

    pub fn write(&mut self, data: &str) -> Result<(), String> {
        self.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        self.master.resize(size(cols, rows)).map_err(|e| e.to_string())
    }
}

impl Drop for Term {
    fn drop(&mut self) {
        let _ = self.killer.kill();
    }
}
