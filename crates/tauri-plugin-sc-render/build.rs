const COMMANDS: &[&str] = &[
    "load_model",
    "load_material",
    "load_container",
    "load_skeleton",
    "load_pose",
    "load_holo",
    "window_shown",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
