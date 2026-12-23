//! List the install's saved characters (`.chf`) and print the overrides of
//! one (the newest, or the given file name).
//!
//! ```bash
//! cargo run -p lab-catalog --release --example character_look -- [name]
//! ```

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let files = lab_catalog::character_files()?;
    for f in &files {
        println!("{:30} {}", f.name, f.path);
    }
    let wanted = std::env::args().nth(1);
    let Some(file) = files.iter().find(|f| {
        wanted
            .as_ref()
            .is_none_or(|w| f.name.eq_ignore_ascii_case(w))
    }) else {
        return Ok(());
    };
    println!("\n== {}", file.name);
    let assets = sc_render::Assets::open()?;
    let catalog = lab_catalog::Catalog::load(&assets)?;
    for p in catalog.character_look(&assets, &file.path)?.parts {
        println!("{} {}", p.material, p.item);
        println!("  file {:?}", p.material_file);
        println!("  textures {:?}", p.textures);
        for s in &p.shapes {
            let far = s
                .offsets
                .chunks(3)
                .map(|o| o.iter().map(|v| v * v).sum::<f32>().sqrt())
                .fold(0.0, f32::max);
            println!(
                "  shape {}: {} vertices, up to {:.1} mm",
                s.geometry,
                s.offsets.len() / 3,
                far * 1000.0
            );
        }
        println!("  params {:?}", p.params);
        println!("  colors {:?}", p.colors);
    }
    Ok(())
}
