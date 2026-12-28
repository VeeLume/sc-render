mod catalog;
mod checks;
mod clips;
mod files;

// Only used by the debug-only bindings export; gate the import so release
// builds don't warn about it.
#[cfg(all(debug_assertions, desktop))]
use specta_typescript::Typescript;
use tauri_specta::{collect_commands, Builder};

/// Where the generated TypeScript IPC bindings land. Anchored to the crate
/// directory, not the working directory — `tauri dev` and `cargo run` from the
/// workspace root have different cwds, and a relative path silently writes the
/// file into the wrong tree.
pub fn bindings_path() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/lib/bindings.ts")
}

/// The single definition of the IPC surface. A command missing from this list
/// exists in Rust but not on the frontend.
///
/// Shared with `src/bin/export_bindings.rs` so CI can regenerate the bindings
/// without launching a window.
pub fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new().commands(collect_commands![
        checks::checks_before,
        checks::checks_keep,
        clips::clip_frames,
        clips::clip_encode,
        clips::clip_avif,
        clips::clip_save,
        clips::clip_copy,
        clips::clip_show,
        catalog::list_items,
        catalog::search_items,
        catalog::item_scene,
        catalog::try_on,
        catalog::list_motions,
        catalog::load_inventory,
        catalog::load_character,
        catalog::list_character_files,
        catalog::character_look,
        catalog::face_motion,
        catalog::list_locations,
        catalog::location,
        catalog::list_ships,
        catalog::ship_view,
        catalog::ship_weapons,
        catalog::ship_hit,
        catalog::ship_exposure,
    ])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = specta_builder();

    // Writes into the source tree, which doesn't exist on a device — running
    // this on mobile panics and kills the app.
    #[cfg(all(debug_assertions, desktop))]
    builder
        .export(Typescript::default(), bindings_path())
        .expect("failed to export typescript bindings");

    #[allow(unused_mut)]
    let mut app = tauri::Builder::default();

    app.plugin(tauri_plugin_sc_render::init())
        .manage(catalog::CatalogState::default())
        .manage(lab_clips::Desk::default())
        .invoke_handler(builder.invoke_handler())
        .setup(move |app| {
            builder.mount_events(app);
            catalog::start_loading(app.handle());

            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_window_state::Builder::new().build())?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
