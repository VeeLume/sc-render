//! What takes long to work out from the game's files, kept on disk until the
//! game or this crate's code changes.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::Path;

use serde::Serialize;
use serde::de::DeserializeOwned;

/// What `build` makes from `archive`, or made before and left in `folder` with
/// the extension `kind`. Only the newest of a kind stays there.
pub(crate) fn kept<T: Serialize + DeserializeOwned>(
    archive: &Path,
    folder: &Path,
    kind: &str,
    build: impl FnOnce() -> crate::Result<T>,
) -> crate::Result<T> {
    let mut h = DefaultHasher::new();
    archive.hash(&mut h);
    if let Ok(m) = std::fs::metadata(archive) {
        (m.len(), m.modified().ok()).hash(&mut h);
    }
    let name = format!("{:016x}-{}.{kind}", h.finish(), env!("CATALOG_CODE"));
    let file = folder.join(name);
    if let Ok(bytes) = std::fs::read(&file)
        && let Ok(there) = rmp_serde::from_slice(&bytes)
    {
        return Ok(there);
    }
    let made = build()?;
    if let Err(e) = keep(&made, folder, &file, kind) {
        eprintln!("the {kind} is not kept: {e}");
    }
    Ok(made)
}

fn keep<T: Serialize>(
    made: &T,
    folder: &Path,
    file: &Path,
    kind: &str,
) -> std::result::Result<(), String> {
    let bytes = rmp_serde::to_vec(made).map_err(|e| e.to_string())?;
    let write = || -> std::io::Result<()> {
        std::fs::create_dir_all(folder)?;
        // Whole or not at all: another process may be reading.
        let part = file.with_extension(format!("{}.part", std::process::id()));
        std::fs::write(&part, bytes)?;
        std::fs::rename(&part, file)?;
        // Those of older game builds and code; one in use stays.
        for old in std::fs::read_dir(folder)?.flatten() {
            let path = old.path();
            if path.extension().is_some_and(|e| e == kind) && path != file {
                let _ = std::fs::remove_file(path);
            }
        }
        Ok(())
    };
    write().map_err(|e| e.to_string())
}
