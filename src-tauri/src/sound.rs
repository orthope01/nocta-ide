//! Startup sound (CC0, see sounds/LICENSE.txt). A startup.wav next to the exe replaces it.

#[tauri::command(async)]
pub fn play_startup() {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_FILENAME, SND_MEMORY, SND_NODEFAULT};
        // embedded bytes live for the whole run, as SND_ASYNC requires
        static BUILT_IN: &[u8] = include_bytes!("../sounds/startup.wav");
        let own = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.join("startup.wav")))
            .filter(|p| p.is_file());
        unsafe {
            match own {
                Some(path) => {
                    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
                    PlaySoundW(wide.as_ptr(), std::ptr::null_mut(), SND_FILENAME | SND_ASYNC | SND_NODEFAULT);
                }
                None => {
                    PlaySoundW(BUILT_IN.as_ptr().cast(), std::ptr::null_mut(), SND_MEMORY | SND_ASYNC | SND_NODEFAULT);
                }
            }
        }
    }
}
