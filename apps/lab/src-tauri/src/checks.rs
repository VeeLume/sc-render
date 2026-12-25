//! The pictures the Checks page compares with: `<app data>/checks/<set>/`.

use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use serde::{Deserialize, Serialize};

use crate::files::{folder, plain};

#[derive(Debug, Serialize, Deserialize, specta::Type)]
pub struct Picture {
    pub name: String,
    /// The file, in base64.
    pub png: String,
}

/// The pictures kept of a set of cases.
#[tauri::command]
#[specta::specta]
pub async fn checks_before(app: tauri::AppHandle, set: String) -> Result<Vec<Picture>, String> {
    let dir = folder(&app, "checks")?.join(plain(&set));
    let Ok(files) = std::fs::read_dir(dir) else {
        return Ok(Vec::new());
    };
    files
        .filter_map(|f| f.ok().map(|f| f.path()))
        .filter(|p| p.extension().is_some_and(|e| e == "png"))
        .map(|p| {
            let png = std::fs::read(&p).map_err(|e| format!("{}: {e}", p.display()))?;
            Ok(Picture {
                name: p.file_stem().unwrap_or_default().to_string_lossy().into(),
                png: BASE64.encode(png),
            })
        })
        .collect()
}

/// Keep a picture for later runs to be compared with, in place of the last.
#[tauri::command]
#[specta::specta]
pub async fn checks_keep(
    app: tauri::AppHandle,
    set: String,
    picture: Picture,
) -> Result<(), String> {
    let dir = folder(&app, "checks")?.join(plain(&set));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let png = BASE64.decode(picture.png).map_err(|e| e.to_string())?;
    let file = dir.join(format!("{}.png", plain(&picture.name)));
    std::fs::write(file, png).map_err(|e| e.to_string())
}
