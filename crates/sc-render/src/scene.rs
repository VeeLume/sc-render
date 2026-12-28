//! What a cell draws: [`SceneItem`], an item and what hangs on it, posed and
//! lit the way the game's inventory shows it. Built from sc-holotable's
//! assembled item (`Visuals::scene`) and its inventory view; the host chooses
//! how to pose what the view has no orientation for ([`Fallback`]) and how
//! records are named in the log.

use sc_extract::{Guid, RecordCollection};
use sc_items::Item;
use sc_items_visuals::{
    Garments, InventoryView, Outfit, Palette, Part, Scene, SceneNote, Visual, ZoneState,
};
use serde::{Deserialize, Serialize};

use crate::outfit::is_mannequin;

/// An item to draw in one cell.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SceneItem {
    pub id: String,
    pub label: String,
    pub root: ScenePart,
    /// Category orientation offset, degrees (on top of the default 90, 0, 0).
    pub offset: [f32; 3],
    /// Extra viewing elevation, degrees (fallback poses only).
    pub elevation: f32,
    pub rig: Vec<SceneLight>,
    /// Cell width / height.
    pub aspect: f32,
    /// The inventory cell in grid units (width, height), when the item has one.
    pub grid: Option<[u32; 2]>,
    /// The animation whose first frame a character stands in; `None` for
    /// anything else, or an actor without a known one.
    pub clip: Option<String>,
    /// The animations a character can play in a loop; empty for anything else.
    pub motions: Vec<SceneMotion>,
    /// The poses a character turns its head with, one frame per direction, for
    /// [`Assets::motion`](crate::Assets::motion); `None` for a mannequin and
    /// anything else.
    pub look: Option<String>,
    /// What could not be resolved (shown in the log).
    pub notes: Vec<String>,
}

/// An animation a character can play.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SceneMotion {
    /// The same for both bodies: `idle`.
    pub id: String,
    /// The `.caf` for this character's skeleton.
    pub clip: String,
    /// One laid on top for the upper body.
    pub over: Option<String>,
}

/// One item's geometry and what hangs on it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ScenePart {
    /// The name the log shows.
    pub record: String,
    /// The item's record GUID; empty for a `.cdf` part that is no item.
    pub guid: String,
    /// Drawn at the item origin.
    pub pieces: Vec<ScenePiece>,
    /// `.chr` whose bones the attachments name; without one they name
    /// geometry nodes of the pieces.
    pub skeleton: Option<String>,
    pub attachments: Vec<SceneAttachment>,
    pub palette: Option<[ScenePaletteEntry; 3]>,
    /// The palette's logo, when it has one.
    pub palette_decal: Option<ScenePaletteDecal>,
    /// Zones of this item's own pieces ([`SubmeshInfo::zone`]) that
    /// something worn over it covers, so they are not drawn; filled by
    /// [`SceneItem::dress`].
    ///
    /// [`SubmeshInfo::zone`]: crate::SubmeshInfo::zone
    pub hidden_zones: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ScenePiece {
    pub geometry: String,
    /// `None`: the geometry's own `MtlName`.
    pub material: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SceneAttachment {
    /// Bone or geometry node; empty for a part skinned to this one's
    /// skeleton, which sits at its origin (a body's head, a head's hair).
    pub bone: String,
    /// Offset from the bone: position, then rotation as a quaternion
    /// `(x, y, z, w)` (a port helper's `Offset`, a `.cdf` part's
    /// `RelPosition` / `RelRotation`).
    pub offset_position: [f32; 3],
    pub offset_rotation: [f32; 4],
    /// The attached item's own helper (bone or node) that meets the bone,
    /// instead of its origin (`ItemOffsetHelperName`).
    pub item_helper: Option<String>,
    /// The parent's port, as the loadout names it; `None` for a `.cdf` part.
    pub port: Option<String>,
    pub part: ScenePart,
}

/// A palette entry, sRGB bytes; gloss 0..=255.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ScenePaletteEntry {
    pub tint: [u8; 3],
    pub spec: [u8; 3],
    pub gloss: u8,
}

/// A palette's logo and the colours of its three parts, which also recolour
/// the stencils of materials that ask for the palette's.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ScenePaletteDecal {
    /// A stencil texture: one part each in red, green and blue. Drawn where
    /// a material names `$TintPaletteDecal`; empty when the palette has only
    /// colours.
    pub texture: String,
    /// sRGB bytes; `None` where the palette leaves a colour out.
    pub colors: [Option<[u8; 3]>; 3],
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SceneLight {
    pub name: String,
    pub pos: [f32; 3],
    /// `Ang3` degrees; projectors shine along local +X.
    pub rot: [f32; 3],
    pub color: [f32; 3],
    pub intensity: f32,
    pub radius: f32,
    pub fov: f32,
    pub casts_shadows: bool,
}

/// What a saved character changes on one of its items: hair dye, eye and skin
/// colour, makeup. The names are the shader's own parameters and slots, and
/// each value takes the place of the material's.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct PartLook {
    /// The item's record GUID (as in [`ScenePart::guid`]).
    pub item: String,
    /// The material the values come from (`HairDyeMaterial`).
    pub material: String,
    /// The `.mtl` the item wears instead of its own (a head's skin).
    pub material_file: Option<String>,
    /// The submaterials the values are for; the others keep their own.
    pub submaterials: Vec<u32>,
    /// Texture files by slot (`TexSlot13`).
    pub textures: Vec<(String, String)>,
    /// Named numbers (`DyeAmount`, `BaseMelanin`).
    pub params: Vec<(String, f32)>,
    /// Named colours, sRGB bytes (`DyeColor`, `FinalSkinTone`).
    pub colors: Vec<(String, [u8; 3])>,
    /// On a head: the face. What the head carries and has no shape of its own
    /// (hair, brows) follows the head's surface.
    pub shapes: Vec<MeshShape>,
}

/// How a mesh differs from its file.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct MeshShape {
    /// The geometry file, lower case.
    pub geometry: String,
    /// Metres each vertex moves: x, y, z in file order.
    pub offsets: Vec<f32>,
}

/// A face animation played on a character's head, frame by frame.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct FaceMotion {
    /// The head's geometry file, lower case.
    pub geometry: String,
    pub fps: u32,
    pub frames: u32,
    /// The bones that move, by name.
    pub bones: Vec<String>,
    /// Where each is at rest, in the head's own space.
    pub places: Vec<[f32; 3]>,
    /// How far each has moved from there and turned about itself, what it
    /// hangs on included: position and rotation `(x, y, z, w)` along the axes
    /// of the head's space, bone after bone, frame after frame.
    pub moves: Vec<f32>,
    /// What else changes the head's surface, before its bones move it.
    pub shapes: Vec<FaceShape>,
    /// How far each shape is on, frame after frame.
    pub weights: Vec<f32>,
    pub skin: FaceSkin,
}

/// Which of the bones that move a head's vertices follow, in vertex order: one
/// entry for each vertex and bone. A renderer needs it to know where the
/// surface ends up. A GPU takes a vertex's strongest four bones of up to eight,
/// which at the fold of an eyelid is off by millimetres, and it turns the
/// normals with the bones, which is wrong where bones slide apart.
#[derive(Debug, Clone, Default, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct FaceSkin {
    pub vertices: Vec<u32>,
    /// Indices into [`FaceMotion::bones`].
    pub bones: Vec<u32>,
    /// The weight in the file, 0 to 1.
    pub whole: Vec<f32>,
    /// The weight on the GPU.
    pub kept: Vec<f32>,
}

/// A change of a mesh's surface.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct FaceShape {
    /// The vertices that move, in file order.
    pub vertices: Vec<u32>,
    /// Metres each of them moves: x, y, z.
    pub offsets: Vec<f32>,
}

/// A pose: the orientation offset on top of the default (90, 0, 0), and a
/// viewing elevation that turns the posed item about the screen's horizontal
/// axis (a pitch in the offset would make the item lean instead).
#[derive(Debug, Clone, Copy)]
pub struct Pose {
    pub offset: [f32; 3],
    pub elevation: f32,
}

/// The poses for items the inventory view has no orientation entry for. The
/// game then shows them unturned; how to show them instead is the host's
/// choice.
#[derive(Debug, Clone, Copy)]
pub struct Fallback {
    pub item: Pose,
    /// An actor (a bare `.chr` with the body skinned on).
    pub character: Pose,
}

impl SceneItem {
    /// The cell for an assembled item: `item` and `visual` are the root's,
    /// `label` its title, `names` how the log names a record.
    pub fn new(
        scene: &Scene,
        item: &Item,
        visual: &Visual,
        view: &InventoryView,
        fallback: &Fallback,
        label: String,
        names: impl Fn(&Guid) -> String,
    ) -> Self {
        let mut notes: Vec<String> = scene.notes.iter().map(|n| note(n, &names)).collect();
        let pose = match view.orientation(item, visual) {
            Some(offset) => Pose {
                offset,
                elevation: 0.0,
            },
            None if scene.is_character() => fallback.character,
            None => {
                notes.push("no inventory orientation entry: fallback pose".into());
                fallback.item
            }
        };
        let rig = view
            .light_group(item, visual)
            .and_then(|g| view.rig(&g))
            .map(|r| {
                r.lights
                    .iter()
                    .filter(|l| l.active)
                    .map(|l| SceneLight {
                        name: l.name.trim_start_matches("SLightItem_").to_string(),
                        pos: l.position,
                        rot: l.rotation,
                        color: l.color,
                        intensity: l.intensity,
                        radius: l.radius,
                        fov: l.fov,
                        casts_shadows: l.casts_shadows,
                    })
                    .collect()
            })
            .unwrap_or_default();
        Self {
            id: scene.root.item.map(|g| g.to_string()).unwrap_or_default(),
            label,
            root: ScenePart::new(&scene.root, "", &names),
            offset: pose.offset,
            elevation: pose.elevation,
            rig,
            aspect: visual.grid.map_or(1.0, |[w, h]| w as f32 / h as f32),
            grid: visual.grid,
            clip: scene
                .is_character()
                .then(|| scene.root.skeleton.as_deref().and_then(standing_clip))
                .flatten()
                .map(str::to_string),
            motions: if scene.is_character() {
                motions(scene.root.skeleton.as_deref().unwrap_or_default())
            } else {
                Vec::new()
            },
            look: (scene.is_character() && !scene.root.item.is_some_and(is_mannequin))
                .then(|| scene.root.skeleton.as_deref().and_then(look_poses))
                .flatten()
                .map(str::to_string),
            notes,
        }
    }

    /// Hide what the worn items cover, by the game's own rule: the pieces of
    /// lower layers ([`Garments::outfit`]) and the items on ports a garment
    /// hides outright (a closed helmet the head). For a character with everything it
    /// wears attached; without this every layer is drawn. A piece whose rule
    /// has conditions stays.
    pub fn dress(&mut self, garments: &Garments) {
        let mut worn = Vec::new();
        self.root.walk(&mut |p| worn.extend(p.guid.parse::<Guid>()));
        let outfit = garments.outfit(&worn);
        let hidden_ports: Vec<String> = worn
            .iter()
            .filter_map(|g| garments.get(g))
            .flat_map(|g| g.hidden_ports.iter().map(|p| p.to_ascii_lowercase()))
            .collect();
        self.root.cover(&outfit, &hidden_ports, &mut self.notes);
    }
}

/// What the two player skeletons can play. The idle is the one of the game's
/// character customizer: ten seconds that end where they start.
fn motions(skeleton: &str) -> Vec<SceneMotion> {
    let idle = idle_clip(skeleton).map(|clip| SceneMotion {
        id: "idle".to_string(),
        clip: clip.to_string(),
        over: None,
    });
    idle.into_iter().collect()
}

pub(crate) fn idle_clip(skeleton: &str) -> Option<&'static str> {
    let s = skeleton.to_ascii_lowercase();
    if s.ends_with("bhm_skeleton_v7.chr") {
        Some("animations/characters/human/male_v7/pu_char_customizer/pu_char_custom_idle_m_01.caf")
    } else if s.ends_with("bhf_skeleton_v2.chr") {
        Some(
            "animations/characters/human/female_v2/pu_char_customizer/pu_char_custom_idle_f_01.caf",
        )
    } else {
        None
    }
}

/// The look poses that turn only neck and head: seven directions from the
/// figure's right to its left, looking up, level and down.
fn look_poses(skeleton: &str) -> Option<&'static str> {
    let s = skeleton.to_ascii_lowercase();
    if s.ends_with("bhm_skeleton_v7.chr") {
        Some("animations/characters/human/male_v7/look_poses/nw_neck_only_lookposes.aim")
    } else if s.ends_with("bhf_skeleton_v2.chr") {
        Some("animations/characters/human/female_v2/look_poses/nw_neck_only_lookposes.aim")
    } else {
        None
    }
}

/// The game's own idle stand, unarmed, for the two player skeletons.
pub(crate) fn standing_clip(skeleton: &str) -> Option<&'static str> {
    let s = skeleton.to_ascii_lowercase();
    if s.ends_with("bhm_skeleton_v7.chr") {
        Some(
            "animations/characters/human/male_v7/locomotion_sets/noweapon/nw_neutral_stand_idle_base_static.caf",
        )
    } else if s.ends_with("bhf_skeleton_v2.chr") {
        Some(
            "animations/characters/human/female_v2/locomotion_sets/noweapon/nw_neutral_stand_idle_base_static.caf",
        )
    } else {
        None
    }
}

impl ScenePart {
    fn walk(&self, f: &mut impl FnMut(&Self)) {
        f(self);
        for a in &self.attachments {
            a.part.walk(f);
        }
    }

    fn cover(&mut self, outfit: &Outfit, hidden_ports: &[String], notes: &mut Vec<String>) {
        if let Ok(guid) = self.guid.parse::<Guid>() {
            self.hidden_zones = outfit.zones_in(&guid, ZoneState::Hidden);
            self.hidden_zones.sort_unstable();
        }
        self.attachments.retain(|a| {
            let Some(port) = &a.port else { return true };
            let hidden = hidden_ports.contains(&port.to_ascii_lowercase());
            if hidden {
                notes.push(format!("{} on {port}: hidden by the outfit", a.part.record));
            }
            !hidden
        });
        for a in &mut self.attachments {
            a.part.cover(outfit, hidden_ports, notes);
        }
    }

    /// The renderer's view of a part: names for the log, palette as bytes,
    /// a skinned attachment's bone empty.
    pub(crate) fn new(part: &Part, parent: &str, names: &impl Fn(&Guid) -> String) -> Self {
        let record = match (&part.item, &part.cdf_attachment) {
            (Some(g), _) => names(g),
            (None, Some(a)) => format!("{parent} / {a}"),
            (None, None) => parent.to_string(),
        };
        Self {
            guid: part.item.map(|g| g.to_string()).unwrap_or_default(),
            pieces: part
                .pieces
                .iter()
                .map(|p| ScenePiece {
                    geometry: p.geometry.clone(),
                    material: p.material.clone(),
                })
                .collect(),
            skeleton: part.skeleton.clone(),
            attachments: part
                .attachments
                .iter()
                .map(|a| SceneAttachment {
                    bone: a.bone.clone().unwrap_or_default(),
                    offset_position: a.offset.position,
                    offset_rotation: a.offset.rotation,
                    item_helper: a.item_helper.clone(),
                    port: a.port.clone(),
                    part: Self::new(&a.part, &record, names),
                })
                .collect(),
            palette: part.palette.as_ref().map(palette_entries),
            palette_decal: part.palette.as_ref().and_then(palette_decal),
            hidden_zones: Vec::new(),
            record,
        }
    }
}

pub(crate) fn note(n: &SceneNote, name: &impl Fn(&Guid) -> String) -> String {
    match n {
        SceneNote::NoGeometry { item } => format!("{}: no geometry for these tags", name(item)),
        SceneNote::CdfUnreadable { path, reason } => format!("{path}: {reason}"),
        SceneNote::CdfAttachmentSkipped { path, attachment } => {
            format!("{path}: attachment {attachment} skipped")
        }
        SceneNote::NoPort { item, port } => {
            format!("{}: no port {port} with a helper", name(item))
        }
        SceneNote::TooDeep { item } => {
            format!("{}: nested too deep, children dropped", name(item))
        }
        other => format!("{other:?}"),
    }
}

fn palette_entries(p: &Palette) -> [ScenePaletteEntry; 3] {
    p.entries.map(|e| ScenePaletteEntry {
        tint: e.tint,
        spec: e.spec,
        gloss: e.glossiness,
    })
}

fn palette_decal(p: &Palette) -> Option<ScenePaletteDecal> {
    let any = !p.decal_texture.is_empty() || p.decal_colors.iter().any(Option::is_some);
    any.then(|| ScenePaletteDecal {
        texture: p.decal_texture.clone(),
        colors: p.decal_colors,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use sc_extract::zone_hash;

    fn guid(n: u8) -> String {
        format!("00000000-0000-0000-0000-0000000000{n:02x}")
    }

    fn part(n: u8, attachments: Vec<(&str, ScenePart)>) -> ScenePart {
        ScenePart {
            record: format!("item {n}"),
            guid: guid(n),
            pieces: Vec::new(),
            skeleton: None,
            attachments: attachments
                .into_iter()
                .map(|(port, part)| SceneAttachment {
                    bone: String::new(),
                    offset_position: [0.0; 3],
                    offset_rotation: [0.0, 0.0, 0.0, 1.0],
                    item_helper: None,
                    port: Some(port.to_string()),
                    part,
                })
                .collect(),
            palette: None,
            palette_decal: None,
            hidden_zones: Vec::new(),
        }
    }

    fn garments(items: &[(u8, i32, &[&str])]) -> Garments {
        let by_guid: serde_json::Map<_, _> = items
            .iter()
            .map(|(n, layer, ports)| {
                let zone = serde_json::json!({
                    "zone": "hips_zone", "hash": zone_hash("hips_zone"), "layer": layer,
                    "visible_layers": [], "conditions": [], "hide_in_first_person": false,
                });
                let garment = serde_json::json!({ "zones": [zone], "hidden_ports": ports });
                (guid(*n), garment)
            })
            .collect();
        serde_json::from_value(serde_json::json!({ "by_guid": by_guid })).expect("garments")
    }

    #[test]
    fn an_outfit_hides_what_it_covers() {
        // A body (1) with a head whose hair is 3, a suit (2) and a helmet (4).
        let head = part(5, vec![("Hair_ItemPort", part(3, vec![]))]);
        let root = part(
            1,
            vec![
                ("Head_ItemPort", head),
                ("Armor_Undersuit", part(2, vec![])),
                ("Armor_Helmet", part(4, vec![])),
            ],
        );
        let mut cell = SceneItem {
            id: String::new(),
            label: String::new(),
            root,
            offset: [0.0; 3],
            elevation: 0.0,
            rig: Vec::new(),
            aspect: 1.0,
            grid: None,
            clip: None,
            motions: Vec::new(),
            look: None,
            notes: Vec::new(),
        };
        cell.dress(&garments(&[
            (1, 0, &[]),
            (2, 1, &[]),
            (4, 0, &["hair_itemport"]),
        ]));
        assert_eq!(cell.root.hidden_zones, [zone_hash("hips_zone")]);
        assert!(cell.root.attachments[1].part.hidden_zones.is_empty());
        assert!(cell.root.attachments[0].part.attachments.is_empty());
        assert_eq!(cell.notes.len(), 1);
    }
}
