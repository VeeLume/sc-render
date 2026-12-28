//! The look of the game's saved characters (`.chf`, in the install's
//! `user/client/0/customcharacters`): hair and brow dye, eye and skin colour,
//! the head's own skin, makeup and shape, keyed by the item they apply to.
//!
//! A `.chf` lists the character's items (a port tree of item GUIDs) and,
//! separately, material overrides by name. Nothing in the file links a
//! material to an item, so they pair by CIG's own naming (`hair_itemport` ↔
//! `HairDyeMaterial`); see [`PORT_MATERIALS`]. Parsing is StarBreaker's
//! `starbreaker-chf`, whose name tables turn the hashed names into strings.
//! Material and texture ids are looked up in the character customizer's
//! record ([`LookFiles`]).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use sc_extract::{Datacore, Guid, svarog_datacore};
use sc_render::{Assets, PartLook};
use svarog_datacore::Value as Dcb;

use crate::{Error, Result};

/// A saved character file.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct CharacterFile {
    /// File name without `.chf`.
    pub name: String,
    pub path: String,
    /// Last modified, seconds since the Unix epoch.
    pub modified: f64,
}

/// What a character changes on its items, one entry per item that has any.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct CharacterLook {
    pub parts: Vec<PartLook>,
    /// What of it could not be read.
    pub notes: Vec<String>,
}

/// Which `.chf` material colours the item on which port. The pairing is by
/// name because the file has no other link; unknown ports are skipped. Last,
/// the submaterials the customizer edits there (`submaterialsToEdit` of its
/// `customizableMaterials`): the skin under the brows is not dyed.
const PORT_MATERIALS: &[(&str, &str, &[u32])] = &[
    ("body_itemport", "BodyMaterial", &[0, 1]),
    ("head_itemport", "Head Material", &[0]),
    ("eyes_itemport", "EyeMaterial", &[0]),
    ("hair_itemport", "HairDyeMaterial", &[0]),
    ("eyebrow_itemport", "EyebrowDyeMaterial", &[0]),
    ("beard_itemport", "BeardDyeMaterial", &[0]),
    (
        "universal_scalp_itemport",
        "UniversalScalpMaterial",
        SCALP_SUBMATERIALS,
    ),
];
const SCALP_SUBMATERIALS: &[u32] = &[1, 2];

/// The shader parameter each colour of the file sets (StarBreaker's
/// `chf_manual_names.tsv`). Any other colour is a whole number under the
/// parameter's own name, stored in the red byte (`Makeup1NumTilesU`).
const COLOR_PARAMS: &[(&str, &str)] = &[
    ("BodyColor", "FinalSkinTone"),
    ("EyeColor", "IrisColor"),
    ("DyeColor", "DyeColor"),
    ("BaseTintColor", "BaseTintColor"),
    ("EyeMakeupColor1", "Makeup1DiffuseR"),
    ("EyeMakeupColor2", "Makeup1DiffuseG"),
    ("EyeMakeupColor3", "Makeup1DiffuseB"),
    ("CheekMakeupColor1", "Makeup2DiffuseR"),
    ("CheekMakeupColor2", "Makeup2DiffuseG"),
    ("CheekMakeupColor3", "Makeup2DiffuseB"),
    ("LipMakeupColor1", "Makeup3DiffuseR"),
    ("LipMakeupColor2", "Makeup3DiffuseG"),
    ("LipMakeupColor3", "Makeup3DiffuseB"),
];

/// The material and texture files a saved character names by id: the
/// `materialLookupTable` of the customizer's `SCharacterGenerationParams`.
#[derive(Serialize, Deserialize)]
pub(crate) struct LookFiles(HashMap<Guid, String>);

impl LookFiles {
    /// Read untyped: the generated types would cost a big DataCore feature.
    pub(crate) fn build(datacore: &Datacore) -> Self {
        let db = datacore.db();
        let mut files = HashMap::new();
        for record in db.records_by_type("SCharacterGenerationParams") {
            let Some(table) = record.get_instance("materialLookupTable") else {
                continue;
            };
            for list in ["materials", "textures"] {
                for entry in table.get_array(list).into_iter().flatten() {
                    let (Dcb::ClassRef(r) | Dcb::StrongPointer(Some(r))) = entry else {
                        continue;
                    };
                    let entry = db.instance(r.struct_index, r.instance_index);
                    if let (Some(id), Some(file)) =
                        (entry.get_guid("guid"), entry.get_str("filePath"))
                    {
                        files.insert(id, file.to_string());
                    }
                }
            }
        }
        Self(files)
    }

    fn get(&self, id: &Value) -> Option<String> {
        self.0.get(&id.as_str()?.parse().ok()?).cloned()
    }
}

/// The install's saved characters, newest first.
pub fn character_files() -> Result<Vec<CharacterFile>> {
    let install = sc_discovery::discover_primary().map_err(|e| Error::Discovery(e.to_string()))?;
    let dir = install.root.join("user/client/0/customcharacters");
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Ok(Vec::new());
    };
    let mut files: Vec<CharacterFile> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("chf")))
        .map(|p| CharacterFile {
            name: p
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default(),
            modified: modified(&p),
            path: p.to_string_lossy().into_owned(),
        })
        .collect();
    files.sort_by(|a, b| b.modified.total_cmp(&a.modified));
    Ok(files)
}

fn modified(p: &Path) -> f64 {
    std::fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0.0, |d| d.as_secs_f64())
}

/// A `.chf` file as JSON.
pub(crate) fn read_character(path: &Path) -> Result<Value> {
    let bad = |e: &dyn std::fmt::Display| Error::Catalog(format!("{}: {e}", path.display()));
    let bytes = std::fs::read(path).map_err(|e| bad(&e))?;
    let json = starbreaker_chf::chf_to_json(&bytes).map_err(|e| bad(&e))?;
    serde_json::from_str(&json).map_err(|e| bad(&e))
}

/// Read what a `.chf` file changes on its character's items.
pub(crate) fn character_look(
    assets: &Assets,
    files: &LookFiles,
    path: impl Into<PathBuf>,
) -> Result<CharacterLook> {
    let v = read_character(&path.into())?;
    let mut notes = Vec::new();
    let mut face = crate::face::face_shapes(assets, &v["dna"], &mut notes);
    let mut items = Vec::new();
    collect_ports(&v["itemport"], &mut items);
    let parts = items
        .iter()
        .filter_map(|(port, item)| {
            let (_, material, submaterials) = PORT_MATERIALS.iter().find(|(p, ..)| p == port)?;
            let m = v["materials"]
                .as_array()?
                .iter()
                .find(|m| m["name"].as_str() == Some(*material))?;
            let subs = m["sub_materials"].as_array()?;
            let mut params: Vec<(String, f32)> = subs
                .iter()
                .flat_map(|s| s["material_params"].as_array().into_iter().flatten())
                .filter_map(|p| {
                    Some((p["name"].as_str()?.to_string(), p["value"].as_f64()? as f32))
                })
                .collect();
            let mut colors = Vec::new();
            for c in subs
                .iter()
                .flat_map(|s| s["material_colors"].as_array().into_iter().flatten())
            {
                let (Some(name), Some(rgb)) =
                    (c["name"].as_str(), c["value"].as_str().and_then(hex_rgb))
                else {
                    continue;
                };
                match COLOR_PARAMS.iter().find(|(n, _)| *n == name) {
                    Some((_, param)) => colors.push((param.to_string(), rgb)),
                    None => params.push((name.to_string(), f32::from(rgb[0]))),
                }
            }
            let textures = subs
                .iter()
                .flat_map(|s| s["textures"].as_array().into_iter().flatten())
                .filter_map(|t| {
                    // The file counts slots from 0, a material from 1.
                    let slot = format!("TexSlot{}", t["index"].as_u64()? + 1);
                    Some((slot, files.get(&t["guid"])?))
                })
                .collect();
            Some(PartLook {
                item: item.clone(),
                material: material.to_string(),
                material_file: files.get(&m["guid"]),
                submaterials: submaterials.to_vec(),
                textures,
                shapes: if port == "head_itemport" {
                    std::mem::take(&mut face)
                } else {
                    Vec::new()
                },
                params,
                colors,
            })
        })
        .collect();
    Ok(CharacterLook {
        parts: with_scalp(parts, &items),
        notes,
    })
}

/// The customizer dyes the scalp along with the hair (its
/// `linkedMaterials`), so what the file leaves out there is the hair's.
fn with_scalp(mut parts: Vec<PartLook>, items: &[(String, String)]) -> Vec<PartLook> {
    let item = |port: &str| items.iter().find(|(p, _)| p == port).map(|(_, i)| i);
    let (Some(hair), Some(scalp)) = (item("hair_itemport"), item("universal_scalp_itemport"))
    else {
        return parts;
    };
    let Some(mut look) = parts.iter().find(|p| p.item == *hair).cloned() else {
        return parts;
    };
    look.item = scalp.clone();
    look.submaterials = SCALP_SUBMATERIALS.to_vec();
    // Of a value named twice the first counts: the scalp's own.
    if let Some(i) = parts.iter().position(|p| p.item == *scalp) {
        let mut own = parts.remove(i);
        own.params.append(&mut look.params);
        own.colors.append(&mut look.colors);
        look = own;
    }
    parts.push(look);
    parts
}

/// `(port name, item GUID)` for every node of the port tree.
fn collect_ports(node: &Value, out: &mut Vec<(String, String)>) {
    if let (Some(name), Some(id)) = (node["name"].as_str(), node["id"].as_str()) {
        out.push((name.to_string(), id.to_string()));
    }
    for c in node["children"].as_array().into_iter().flatten() {
        collect_ports(c, out);
    }
}

/// `#rrggbb` or `#rrggbbaa` to sRGB bytes.
fn hex_rgb(s: &str) -> Option<[u8; 3]> {
    let s = s.strip_prefix('#')?;
    let byte = |i: usize| u8::from_str_radix(s.get(i..i + 2)?, 16).ok();
    Some([byte(0)?, byte(2)?, byte(4)?])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_scalp_takes_the_hairs_dye_but_keeps_its_own_values() {
        let part = |item: &str, params: &[(&str, f32)]| PartLook {
            item: item.to_string(),
            material: String::new(),
            material_file: None,
            submaterials: vec![0],
            textures: Vec::new(),
            params: params.iter().map(|(k, v)| (k.to_string(), *v)).collect(),
            colors: Vec::new(),
            shapes: Vec::new(),
        };
        let items = [("hair_itemport", "h"), ("universal_scalp_itemport", "s")]
            .map(|(p, i)| (p.to_string(), i.to_string()));
        let hair = part("h", &[("DyeAmount", 0.8), ("BaseMelanin", 0.2)]);
        let parts = with_scalp(vec![hair.clone()], &items);
        assert_eq!(parts[1].item, "s");
        assert_eq!(parts[1].params, hair.params);
        let own = part("s", &[("DyeAmount", 0.1)]);
        let parts = with_scalp(vec![hair, own], &items);
        let first = parts[1].params.iter().find(|(k, _)| k == "DyeAmount");
        assert_eq!(first.map(|(_, v)| *v), Some(0.1));
    }

    #[test]
    fn hex_colours() {
        assert_eq!(hex_rgb("#d69b85ff"), Some([0xd6, 0x9b, 0x85]));
        assert_eq!(hex_rgb("#010203"), Some([1, 2, 3]));
        assert_eq!(hex_rgb("d69b85"), None);
    }
}
