//! `CATALOG_CODE` changes with whatever decides what a catalog holds: this
//! crate's source and the versions of its dependencies, sc-holotable's above
//! all. A catalog kept by other code is not read (`Catalog::load_kept`).

use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};

fn main() {
    let here = std::env::var("CARGO_MANIFEST_DIR").expect("set by cargo");
    let mut files: Vec<PathBuf> = std::fs::read_dir("src")
        .expect("the source")
        .flatten()
        .map(|f| f.path())
        .collect();
    files.sort();
    let locks = Path::new(&here).ancestors().map(|d| d.join("Cargo.lock"));
    files.extend(locks.into_iter().find(|f| f.exists()));
    let mut h = DefaultHasher::new();
    for file in &files {
        println!("cargo::rerun-if-changed={}", file.display());
        std::fs::read(file).expect("a readable file").hash(&mut h);
    }
    println!("cargo::rerun-if-changed=src");
    println!("cargo::rustc-env=CATALOG_CODE={:016x}", h.finish());
}
