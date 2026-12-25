//! What the clip page needs of the app: encoders for the formats a page cannot
//! write, and a place for the finished files, `<app data>/clips/`.

use std::path::PathBuf;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use lab_clips::{Desk, Format};
use tauri::State;

use crate::files::{folder, plain};

/// Keep the frames of a clip, PNG files in base64 that show for `seconds`
/// together, for `clip_encode`.
#[tauri::command]
#[specta::specta]
pub async fn clip_frames(
    desk: State<'_, Desk>,
    png: Vec<String>,
    seconds: f64,
) -> Result<(), String> {
    desk.put(&png, seconds).map_err(|e| e.to_string())
}

/// The kept frames as a file, in base64; `quality` from 0 (small) to 100.
#[tauri::command]
#[specta::specta]
pub async fn clip_encode(
    desk: State<'_, Desk>,
    format: Format,
    quality: f32,
) -> Result<String, String> {
    desk.encode(format, quality).map_err(|e| e.to_string())
}

/// The clip page's AV1 pictures as an AVIF file, in base64.
#[tauri::command]
#[specta::specta]
pub async fn clip_avif(video: lab_clips::Video) -> Result<String, String> {
    lab_clips::avif(&video).map_err(|e| e.to_string())
}

/// Save a finished clip, `data` in base64, under a name nothing has yet, and
/// drop its frames; returns the path.
#[tauri::command]
#[specta::specta]
pub async fn clip_save(
    app: tauri::AppHandle,
    desk: State<'_, Desk>,
    name: String,
    extension: String,
    data: String,
) -> Result<String, String> {
    desk.clear();
    let bytes = BASE64.decode(data).map_err(|e| e.to_string())?;
    let dir = folder(&app, "clips")?;
    let extension = plain(&extension);
    let name = match plain(&name) {
        n if n.is_empty() => "clip".into(),
        n => n,
    };
    let path = (1..)
        .map(|i| match i {
            1 => dir.join(format!("{name}.{extension}")),
            _ => dir.join(format!("{name}-{i}.{extension}")),
        })
        .find(|p| !p.exists())
        .ok_or("no free name")?;
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}

/// Put a saved clip on the clipboard as a file, to paste into a chat.
#[tauri::command]
#[specta::specta]
pub async fn clip_copy(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let path = saved(&app, &path)?;
    #[cfg(windows)]
    {
        let _open = clipboard_win::Clipboard::new_attempts(10).map_err(|e| e.to_string())?;
        clipboard_win::raw::empty().map_err(|e| e.to_string())?;
        clipboard_win::raw::set_file_list(&[path]).map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    Err(format!("copy {path} yourself: this works on Windows only"))
}

/// Show a saved clip in its folder.
#[tauri::command]
#[specta::specta]
pub async fn clip_show(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let path = saved(&app, &path)?;
    tauri_plugin_opener::reveal_item_in_dir(path).map_err(|e| e.to_string())
}

/// `path` if it is one of the clips.
fn saved(app: &tauri::AppHandle, path: &str) -> Result<String, String> {
    let file = PathBuf::from(path);
    if file.parent() == Some(folder(app, "clips")?.as_path()) && file.is_file() {
        Ok(path.to_string())
    } else {
        Err(format!("{path} is not there any more"))
    }
}
