use std::{fs, io::Write, path::Path};

/// The editor does not open anything larger, to avoid freezing.
const MAX_FILE: u64 = 150 * 1024 * 1024;

/// One folder at a time: (is folder, name, full path). Folders come first.
pub fn list(dir: &Path) -> Result<Vec<(bool, String, String)>, String> {
    let mut out = Vec::new();
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let is_dir = entry.file_type().map_or(false, |t| t.is_dir());
        out.push((
            is_dir,
            entry.file_name().to_string_lossy().into_owned(),
            entry.path().to_string_lossy().into_owned(),
        ));
    }
    out.sort_by_cached_key(|(d, n, _)| (!*d, n.to_lowercase()));
    Ok(out)
}

pub fn read(path: &Path) -> Result<Vec<u8>, String> {
    let size = fs::metadata(path).map_err(|e| e.to_string())?.len();
    if size > MAX_FILE {
        return Err("File is larger than 150 MB".into());
    }
    fs::read(path).map_err(|e| e.to_string())
}

/// Write through a temporary file: an interruption keeps the old content intact.
pub fn write(path: &Path, data: &[u8]) -> Result<(), String> {
    // a link must stay a link, so write to its target
    let target = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let mut name = target.file_name().ok_or("Missing file name")?.to_os_string();
    name.push(format!(".nocta-{}.tmp", std::process::id()));
    let temp = target.with_file_name(name);
    let result = (|| {
        let mut file = fs::File::create(&temp)?;
        file.write_all(data)?;
        file.sync_all()?;
        drop(file);
        if let Ok(meta) = fs::metadata(&target) {
            fs::set_permissions(&temp, meta.permissions())?;
        }
        fs::rename(&temp, &target)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result.map_err(|e: std::io::Error| e.to_string())
}

/// New file or folder; existing ones are not overwritten.
pub fn create(path: &Path, dir: bool) -> Result<(), String> {
    let result = if dir {
        fs::create_dir(path)
    } else {
        fs::OpenOptions::new().write(true).create_new(true).open(path).map(drop)
    };
    result.map_err(|e| e.to_string())
}

pub fn rename(from: &Path, to: &Path) -> Result<(), String> {
    // changing only letter case is allowed on Windows
    let same = from.to_string_lossy().to_lowercase() == to.to_string_lossy().to_lowercase();
    if to.exists() && !same {
        return Err("This name is already taken".into());
    }
    fs::rename(from, to).map_err(|e| e.to_string())
}

/// Delete only to the recycle bin.
pub fn delete(path: &Path) -> Result<(), String> {
    trash::delete(path).map_err(|e| e.to_string())
}
