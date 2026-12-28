//! The face of a saved character. Every player head is one mesh per gender; a
//! `.chf` says for each of 13 face parts which of the game's heads it takes
//! after, up to four of them, and how much. The `.dna` file beside a mesh
//! (head, eyes, teeth) holds how each vertex moves for each head and part.
//! The formats are StarBreaker's findings, its `starbreaker-dna` reads them.
//!
//! The joints' own offsets are left out: a skin binds to the rest pose, and
//! the figure's pose does not move the face.

use sc_render::{Assets, MeshShape};
use serde_json::Value;
use starbreaker_dna::DnaFile;

use crate::{Error, Result};

/// The file's face parts, in the order the `.dna` numbers them.
pub(crate) const PARTS: [&str; 13] = [
    "EyebrowLeft",
    "EyebrowRight",
    "EyeLeft",
    "EyeRight",
    "Nose",
    "EarLeft",
    "EarRight",
    "CheekLeft",
    "CheekRight",
    "Mouth",
    "Jaw",
    "Crown",
    "Neck",
];

/// How much of each head goes into each part: `(head, part, share)`, the
/// shares of a part adding up to 1.
pub(crate) fn shares(dna: &Value) -> Vec<(usize, usize, f32)> {
    let mut out = Vec::new();
    for (part, name) in PARTS.iter().enumerate() {
        let blends: Vec<(usize, f32)> = dna["face_parts"][name]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|b| Some((b["head_id"].as_u64()? as usize, b["value"].as_u64()? as f32)))
            .filter(|(_, v)| *v > 0.0)
            .collect();
        let sum: f32 = blends.iter().map(|(_, v)| v).sum();
        out.extend(blends.into_iter().map(|(head, v)| (head, part, v / sum)));
    }
    out
}

/// How the meshes of the face move for the character with this `dna` (a
/// `.chf`'s, as JSON). A mesh whose file cannot be read keeps its own shape,
/// with a line in `notes`.
pub(crate) fn face_shapes(assets: &Assets, dna: &Value, notes: &mut Vec<String>) -> Vec<MeshShape> {
    let Some(head) = dna["gender_hash"]
        .as_str()
        .filter(|h| h.starts_with("protos_"))
    else {
        return Vec::new();
    };
    let gender = if head.contains("_female_") {
        "female"
    } else {
        "male"
    };
    let dir = format!("objects/characters/human/heads/{gender}/pu/{head}/");
    let shares = shares(dna);
    let files: Vec<String> = assets
        .source()
        .find(|n| n.ends_with(".dna") || n.ends_with(".DNA"))
        .map(|e| e.name.replace('\\', "/").to_ascii_lowercase())
        .map(|n| n.strip_prefix("data/").unwrap_or(&n).to_string())
        // The detail levels have files of their own.
        .filter(|n| n.starts_with(&dir) && !n.contains("_lod"))
        .collect();
    let mut out = Vec::new();
    for file in files {
        let geometry = format!("{}.skin", &file[..file.len() - 4]);
        let Ok(model) = assets.model(&geometry) else {
            continue;
        };
        match offsets(assets, &file, model.info.vertex_count as usize, &shares) {
            Ok(offsets) => out.push(MeshShape { geometry, offsets }),
            Err(e) => notes.push(format!("face: {e}")),
        }
    }
    out
}

/// How far a face `file` moves each of its mesh's `vertices` for these shares.
fn offsets(
    assets: &Assets,
    file: &str,
    vertices: usize,
    shares: &[(usize, usize, f32)],
) -> Result<Vec<f32>> {
    let bytes = assets.source().read_data(file)?;
    let bad = |e: starbreaker_dna::DnaError| Error::Catalog(format!("{file}: {e}"));
    let dna = DnaFile::read(&bytes).map_err(bad)?;
    // The mesh's own count: the file's is wrong for some heads.
    let morphs = dna.neutral_morphs(vertices).map_err(bad)?;
    let parts = morphs.regions();
    let mut weights = vec![0.0; morphs.num_controls()];
    for &(head, part, share) in shares {
        // Head 0 is the mesh as it is.
        let Some(local) = parts.iter().position(|p| *p == part).filter(|_| head > 0) else {
            continue;
        };
        if let Some(w) = weights.get_mut((head - 1) * parts.len() + local) {
            *w += share;
        }
    }
    Ok(morphs.decode(&weights).into_iter().flatten().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shares_of_a_part_add_up_to_one() {
        let dna = serde_json::json!({ "face_parts": {
            "Nose": [
                { "head_id": 3, "value": 20000 }, { "head_id": 0, "value": 10000 },
                { "head_id": 9, "value": 10000 }, { "head_id": 7, "value": 0 },
            ],
        } });
        assert_eq!(shares(&dna), [(3, 4, 0.5), (0, 4, 0.25), (9, 4, 0.25)]);
    }
}
