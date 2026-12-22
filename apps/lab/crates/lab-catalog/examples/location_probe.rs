//! What a location gives the renderer: its lamps, and the brightness of its
//! panorama; `--raw <file>` writes the panorama (half-float RGBA).
//!
//! ```bash
//! cargo run -p lab-catalog --release --example location_probe -- hangar
//! ```

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let id = args.first().map_or("hangar", String::as_str);
    let assets = sc_render::Assets::open()?;
    let started = std::time::Instant::now();
    let place = lab_catalog::location(&assets, id)?;
    println!("{place:#?}\nread in {:?}", started.elapsed());
    let started = std::time::Instant::now();
    let s = &place.surroundings;
    let image = assets.surroundings(&s.container, &s.file)?;
    println!(
        "panorama {} x {}, {:?}",
        image.width,
        image.height,
        started.elapsed()
    );
    if let Some(at) = args.iter().position(|a| a == "--raw") {
        std::fs::write(&args[at + 1], &image.data)?;
    }
    Ok(())
}
