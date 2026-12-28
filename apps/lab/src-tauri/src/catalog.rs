//! The item catalog: DataCore → render recipes, built once on a background
//! thread at startup (it takes ~40 s); commands wait for it.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, OnceLock};

use lab_catalog::{
    Body, Catalog, ChildSpec, ExposureDirection, HangarShip, InventoryNode, ItemSummary,
    ShipSummary, ShotResult, ShotSpec, TryOn, WeaponSummary,
};
use sc_render::{FaceMotion, Location, SceneItem};
use tauri::{AppHandle, Manager};
use tauri_plugin_sc_render::ScRenderExt;

#[derive(Default)]
pub struct CatalogState {
    catalog: OnceLock<Result<Arc<Catalog>, String>>,
}

/// Start building the catalog; call once from `setup`.
pub fn start_loading(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let load = || {
            let assets = app.sc_render().assets()?;
            let catalog = Catalog::load(&assets).map_err(|e| e.to_string())?;
            Ok(Arc::new(catalog))
        };
        // Commands wait for an answer, also when there is none.
        let loaded = catch_unwind(AssertUnwindSafe(load))
            .unwrap_or_else(|_| Err("reading the catalog crashed, see the console".into()));
        let _ = app.state::<CatalogState>().catalog.set(loaded);
    });
}

/// Block until the catalog is built.
fn wait(app: &AppHandle) -> Result<Arc<Catalog>, String> {
    app.state::<CatalogState>().catalog.wait().clone()
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

/// Every item with a recipe, by label.
#[tauri::command]
#[specta::specta]
pub async fn list_items(app: AppHandle) -> Result<Vec<ItemSummary>, String> {
    blocking(move || Ok(wait(&app)?.all())).await
}

/// Items whose display or record name contains every word of `query`.
#[tauri::command]
#[specta::specta]
pub async fn search_items(app: AppHandle, query: String) -> Result<Vec<ItemSummary>, String> {
    blocking(move || Ok(wait(&app)?.search(&query, 200))).await
}

/// The render scene of an item; `children` replaces its default loadout;
/// `body` picks armor and clothing variants (default female).
#[tauri::command]
#[specta::specta]
pub async fn item_scene(
    app: AppHandle,
    guid: String,
    children: Option<Vec<ChildSpec>>,
    body: Option<Body>,
) -> Result<SceneItem, String> {
    blocking(move || {
        let catalog = wait(&app)?;
        let assets = app.sc_render().assets()?;
        catalog
            .scene(
                &assets,
                &guid,
                children.as_deref(),
                body.unwrap_or_default(),
            )
            .map_err(|e| e.to_string())
    })
    .await
}

/// `worn` (item GUIDs, in the order they are put on) tried on by `character`
/// (an actor with what is attached to it), else by a shop mannequin.
#[tauri::command]
#[specta::specta]
pub async fn try_on(
    app: AppHandle,
    body: Body,
    character: Option<ChildSpec>,
    worn: Vec<String>,
) -> Result<TryOn, String> {
    blocking(move || {
        let catalog = wait(&app)?;
        let assets = app.sc_render().assets()?;
        catalog
            .try_on(&assets, body, character.as_ref(), &worn)
            .map_err(|e| e.to_string())
    })
    .await
}

/// Every animation the game has for a body: `.caf` paths, in a `.dba` as `<file>.dba#<path>`.
#[tauri::command]
#[specta::specta]
pub async fn list_motions(app: AppHandle, body: Body) -> Result<Vec<String>, String> {
    blocking(move || Ok(lab_catalog::motions(&*app.sc_render().assets()?, body))).await
}

/// The locations a ship can be shown in: id and label.
#[tauri::command]
#[specta::specta]
pub async fn list_locations() -> Result<Vec<(String, String)>, String> {
    Ok(lab_catalog::locations())
}

/// The light at a location.
#[tauri::command]
#[specta::specta]
pub async fn location(app: AppHandle, id: String) -> Result<Location, String> {
    blocking(move || {
        let assets = app.sc_render().assets()?;
        lab_catalog::location(&assets, &id).map_err(|e| e.to_string())
    })
    .await
}

/// The listed player ships and vehicles, by label.
#[tauri::command]
#[specta::specta]
pub async fn list_ships(app: AppHandle) -> Result<Vec<ShipSummary>, String> {
    blocking(move || Ok(wait(&app)?.ships())).await
}

/// A ship with its stock loadout, ready to draw, with its damage tooling.
#[tauri::command]
#[specta::specta]
pub async fn ship_view(app: AppHandle, guid: String) -> Result<HangarShip, String> {
    blocking(move || {
        let catalog = wait(&app)?;
        let assets = app.sc_render().assets()?;
        catalog.ship(&assets, &guid).map_err(|e| e.to_string())
    })
    .await
}

/// Every ship gun with damage.
#[tauri::command]
#[specta::specta]
pub async fn ship_weapons(app: AppHandle) -> Result<Vec<WeaponSummary>, String> {
    blocking(move || Ok(wait(&app)?.ship_weapons())).await
}

/// One shot at a ship's stock loadout.
#[tauri::command]
#[specta::specta]
pub async fn ship_hit(app: AppHandle, guid: String, shot: ShotSpec) -> Result<ShotResult, String> {
    blocking(move || {
        let catalog = wait(&app)?;
        let assets = app.sc_render().assets()?;
        catalog
            .ship_hit(&assets, &guid, &shot)
            .map_err(|e| e.to_string())
    })
    .await
}

/// Attack directions on one of a ship's components, shallowest first.
#[tauri::command]
#[specta::specta]
pub async fn ship_exposure(
    app: AppHandle,
    guid: String,
    component: u32,
    samples: u32,
) -> Result<Vec<ExposureDirection>, String> {
    blocking(move || {
        let catalog = wait(&app)?;
        let assets = app.sc_render().assets()?;
        catalog
            .ship_exposure(&assets, &guid, component, samples)
            .map_err(|e| e.to_string())
    })
    .await
}

/// A Starlume inventory dump, resolved; by default the dev build's
/// `%APPDATA%/starlume-dev/dossier/inventory.json`.
#[tauri::command]
#[specta::specta]
pub async fn load_inventory(
    app: AppHandle,
    path: Option<String>,
) -> Result<Vec<InventoryNode>, String> {
    blocking(move || {
        let json = read_dump(&app, path)?;
        wait(&app)?.inventory(&json).map_err(|e| e.to_string())
    })
    .await
}

/// The install's saved characters (`.chf`), newest first.
#[tauri::command]
#[specta::specta]
pub async fn list_character_files() -> Result<Vec<lab_catalog::CharacterFile>, String> {
    blocking(|| lab_catalog::character_files().map_err(|e| e.to_string())).await
}

/// What a saved character changes on its items: hair dye, eyes, skin, makeup
/// and the shape of its face.
#[tauri::command]
#[specta::specta]
pub async fn character_look(
    app: AppHandle,
    path: String,
) -> Result<lab_catalog::CharacterLook, String> {
    blocking(move || {
        let catalog = wait(&app)?;
        let assets = app.sc_render().assets()?;
        catalog
            .character_look(&assets, path)
            .map_err(|e| e.to_string())
    })
    .await
}

/// The game's face animation `clip` on the head `geometry` (its `.skin`), with
/// the face of the saved character `file` (`.chf`).
#[tauri::command]
#[specta::specta]
pub async fn face_motion(
    app: AppHandle,
    geometry: String,
    clip: String,
    file: Option<String>,
) -> Result<FaceMotion, String> {
    blocking(move || {
        let assets = app.sc_render().assets()?;
        let file = file.as_deref().map(std::path::Path::new);
        lab_catalog::face_motion(&assets, &geometry, &clip, file).map_err(|e| e.to_string())
    })
    .await
}

/// The player's character (actor, body, everything worn) from the same
/// dump; `None` when it has no player stash.
#[tauri::command]
#[specta::specta]
pub async fn load_character(
    app: AppHandle,
    path: Option<String>,
) -> Result<Option<InventoryNode>, String> {
    blocking(move || {
        let json = read_dump(&app, path)?;
        wait(&app)?.character(&json).map_err(|e| e.to_string())
    })
    .await
}

fn read_dump(app: &AppHandle, path: Option<String>) -> Result<String, String> {
    let path = match path {
        Some(p) => p.into(),
        None => app
            .path()
            .data_dir()
            .map_err(|e| e.to_string())?
            .join("starlume-dev/dossier/inventory.json"),
    };
    std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))
}
