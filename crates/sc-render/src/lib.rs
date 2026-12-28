//! Star Citizen render inputs, read from the local install and shaped for a
//! GPU renderer: models as one packed vertex/index buffer plus a description
//! ([`ModelInfo`]), materials as plain data ([`MaterialInfo`]), textures as
//! decoded RGBA8 ([`Rgba`]); and what the views draw, built from
//! sc-holotable's assembly: a cell's [`SceneItem`], a ship view's
//! [`ShipScene`].
//!
//! Nothing here ships game data: everything is read from the user's own
//! `Data.p4k` at runtime.

mod container;
mod holo;
mod location;
mod model;
mod motion;
mod outfit;
mod published;
mod scene;
mod ship;
mod texture;
mod texture_files;
pub mod wire;

pub use container::{ContainerLamp, ContainerScene, PlacedPiece};
pub use holo::{Holo, HoloEdgeLevel, HoloGeometry, HoloInfo, HoloPart, HoloRequest};
pub use location::{Location, LocationLight, Room, Star, Surroundings, SurroundingsRef};
pub use model::{Model, ModelInfo, NodeInfo, SubmeshInfo, strongest_four};
pub use outfit::{Outfit, character_scene, mannequin_scene};
pub use published::follow_tags;
pub use scene::{
    FaceMotion, FaceShape, FaceSkin, Fallback, MeshShape, PartLook, Pose, SceneAttachment,
    SceneItem, SceneLight, SceneMotion, ScenePaletteDecal, ScenePaletteEntry, ScenePart,
    ScenePiece,
};
pub use ship::{InteriorBrush, NodePart, ShipScene};
pub use texture::{Mip, Rgba, TextureKind, Volume};

use std::collections::HashMap;
use std::path::Path;

pub use sc_extract;
use sc_extract::{AssetSource, Material};
use sc_items_visuals::{Palettes, Scene};
use serde::{Deserialize, Serialize};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("no Star Citizen install found: {0}")]
    Discovery(String),
    #[error(transparent)]
    Extract(#[from] sc_extract::Error),
    #[error("texture decode failed: {0}")]
    Decode(String),
    #[error("no such animation: {0}")]
    NoAnimation(String),
}

pub type Result<T> = std::result::Result<T, Error>;

/// An authored material path with its extension.
fn mtl(path: &str) -> String {
    if path.to_ascii_lowercase().ends_with(".mtl") {
        path.to_string()
    } else {
        format!("{path}.mtl")
    }
}

/// An open install. It keeps nothing it has read: the page does.
pub struct Assets {
    source: AssetSource,
    textures: texture_files::TextureFiles,
    install: Option<String>,
}

impl Assets {
    /// Open the primary install (LIVE first).
    pub fn open() -> Result<Self> {
        let install =
            sc_discovery::discover_primary().map_err(|e| Error::Discovery(e.to_string()))?;
        Ok(Self::new(AssetSource::from_install(&install)?))
    }

    /// Open the `Data.p4k` at `p4k`, for a host that shows a chosen channel.
    pub fn open_at(p4k: &Path) -> Result<Self> {
        let mut assets = Self::new(AssetSource::open(p4k)?);
        assets.install = Some(p4k.to_string_lossy().into_owned());
        Ok(assets)
    }

    /// [`open_at`](Self::open_at) through a saved
    /// [`sc_extract::AssetIndex`], which leaves the archive's file list
    /// unloaded. Without a usable index this is a plain `open_at`.
    pub fn open_at_indexed(p4k: &Path, index_file: &Path) -> Result<Self> {
        let mut assets = Self::new(AssetSource::open_indexed(p4k, index_file)?);
        assets.install = Some(p4k.to_string_lossy().into_owned());
        Ok(assets)
    }

    /// Read from an archive the host already opened.
    pub fn new(source: AssetSource) -> Self {
        Self {
            source,
            textures: Default::default(),
            install: None,
        }
    }

    /// The path [`open_at`](Self::open_at) was given, which names this
    /// install to the plugin.
    pub fn install(&self) -> Option<&str> {
        self.install.as_deref()
    }

    /// The install's archive.
    pub fn source(&self) -> &AssetSource {
        &self.source
    }

    /// A geometry file (`.cgf` / `.cga` / `.skin`) packed for upload.
    pub fn model(&self, path: &str) -> Result<Model> {
        self.model_level(path, 0)
    }

    /// [`model`](Self::model) at one of the game's detail levels, 0 being
    /// the full mesh; a file without that level gives its nearest finer one
    /// ([`ModelInfo::level`] says which).
    pub fn model_level(&self, path: &str, level: u8) -> Result<Model> {
        let g = sc_extract::MeshGeometry::read_level(&self.source, path, level)?;
        Ok(Model::pack(path, &g))
    }

    /// A `.chr` skeleton's bones, model space.
    pub fn skeleton(&self, path: &str) -> Result<Vec<BoneInfo>> {
        let s = sc_extract::Skeleton::read(&self.source, path)?;
        Ok(s.bones
            .into_iter()
            .map(|b| BoneInfo {
                name: b.name,
                parent: b.parent.map(|p| p as u32),
                position: b.position,
                rotation: b.rotation,
            })
            .collect())
    }

    /// [`skeleton`](Self::skeleton) at the first frame of an animation
    /// (`.caf`): the same bones, moved. Bones the clip leaves out keep their
    /// place relative to their parent.
    pub fn pose(&self, skeleton: &str, clip: &str) -> Result<Vec<BoneInfo>> {
        let s = sc_extract::Skeleton::read(&self.source, skeleton)?;
        let mut pose = sc_extract::Pose::new(&s);
        pose.apply(&self.clip(clip)?, 0.0, 1.0);
        Ok(s.bones
            .into_iter()
            .zip(pose.model_space())
            .map(|(b, at)| BoneInfo {
                name: b.name,
                parent: b.parent.map(|p| p as u32),
                position: at.position,
                rotation: at.rotation,
            })
            .collect())
    }

    /// An animation file's clip, or the one `#` names in it.
    fn clip(&self, path: &str) -> Result<sc_extract::AnimationClip> {
        let (file, name) = path.split_once('#').unwrap_or((path, ""));
        let clips = sc_extract::AnimationClips::read(&self.source, file)?;
        let is_it = |c: &sc_extract::AnimationClip| {
            name.is_empty() || c.name.replace('\\', "/").eq_ignore_ascii_case(name)
        };
        let found = clips.clips.into_iter().find(is_it);
        found.ok_or_else(|| Error::NoAnimation(path.to_string()))
    }

    /// Every frame of an animation (`.caf`) on a skeleton. `over` is laid on
    /// top of it for the upper body, from the lower spine up: the game holds a
    /// lowered rifle that way over whatever the legs do. A clip packed in a
    /// `.dba` is `<file>.dba#<name>.caf`.
    ///
    /// On the two player skeletons the game's stand lies under everything, and
    /// a clip that moves only part of the body plays over the idle; one that adds
    /// to a pose plays over the stand, which it is made for. On any other, bones
    /// the clip leaves out keep their place relative to their parent.
    ///
    /// Look poses (`.aim`, [`SceneItem::look`]) come as they are, one frame each.
    pub fn motion(&self, skeleton: &str, clip: &str, over: Option<&str>) -> Result<Motion> {
        let s = sc_extract::Skeleton::read(&self.source, skeleton)?;
        if clip.to_ascii_lowercase().ends_with(".aim") {
            let poses = motion::read_look_poses(self.source.read_data(clip)?)?;
            let poses = poses.ok_or_else(|| Error::NoAnimation(clip.to_string()))?;
            let poses = motion::Layers::new(&s, None, poses, None);
            return Ok(motion::sample(&s, &poses));
        }
        Ok(motion::sample(&s, &self.layers(&s, skeleton, clip, over)?))
    }

    /// To look through many animations of a skeleton: each file is read once,
    /// and only some moments of its clips are worked out.
    pub fn motion_reader(&self, skeleton: &str) -> Result<MotionReader<'_>> {
        let clip = |path: Option<&str>| path.map(|p| self.clip(p)).transpose();
        Ok(MotionReader {
            assets: self,
            stance: clip(scene::standing_clip(skeleton))?,
            idle: clip(scene::idle_clip(skeleton))?,
            skeleton: sc_extract::Skeleton::read(&self.source, skeleton)?,
        })
    }

    /// Animations one after the other on a skeleton, each fading into the next;
    /// with `looped` the last into the first, so that the whole goes round
    /// without a jump. Each is laid over the others as in [`Self::motion`].
    pub fn motion_chain(
        &self,
        skeleton: &str,
        steps: &[MotionStep],
        looped: bool,
    ) -> Result<Motion> {
        let s = sc_extract::Skeleton::read(&self.source, skeleton)?;
        if steps.is_empty() {
            return Err(Error::NoAnimation("a chain of none".to_string()));
        }
        let layers = steps
            .iter()
            .map(|step| self.layers(&s, skeleton, &step.clip, step.over.as_deref()))
            .collect::<Result<Vec<_>>>()?;
        Ok(motion::chain(&s, steps, &layers, looped))
    }

    /// What plays together for a clip, on the skeleton read from `path`.
    fn layers(
        &self,
        skeleton: &sc_extract::Skeleton,
        path: &str,
        clip: &str,
        over: Option<&str>,
    ) -> Result<motion::Layers> {
        let stance = scene::standing_clip(path)
            .map(|p| self.clip(p))
            .transpose()?;
        let mut base = self.clip(clip)?;
        let mut top = over.map(|p| self.clip(p)).transpose()?;
        if let Some(top) = &mut top {
            motion::keep_upper_body(top, skeleton);
        } else if motion::is_partial(&base, skeleton)
            && let Some(idle) = scene::idle_clip(path)
        {
            top = Some(std::mem::replace(&mut base, self.clip(idle)?));
        }
        Ok(motion::Layers::new(skeleton, stance, base, top))
    }

    /// Give the parts whose record names no tint palette the one their
    /// material brings, as the game does: a ship's turrets, doors and
    /// components, plain loot boxes. For a scene just assembled, before
    /// [`SceneItem::new`] or [`ShipScene::new`]; without it their tinted
    /// layers have no colour. Reads a model's file for the material it names,
    /// each only once.
    ///
    /// ```no_run
    /// # fn demo(assets: &sc_render::Assets, palettes: &sc_items_visuals::Palettes, mut scene: sc_items_visuals::Scene) {
    /// assets.fill_palettes(&mut scene, palettes);
    /// let ship = sc_render::ShipScene::new(&scene, "Aurora MR".into(), |g| g.to_string());
    /// # }
    /// ```
    pub fn fill_palettes(&self, scene: &mut Scene, palettes: &Palettes) {
        let mut read = HashMap::new();
        scene.fill_palettes(palettes, |piece| {
            read.entry((piece.geometry.clone(), piece.material.clone()))
                .or_insert_with(|| match &piece.material {
                    Some(path) => Material::read(&self.source, &mtl(path)).ok(),
                    None => Material::of_geometry(&self.source, &piece.geometry).ok()?,
                })
                .clone()
        });
    }

    /// A `.mtl` file (authored path, extension optional).
    pub fn material(&self, path: &str) -> Result<MaterialInfo> {
        let path = mtl(path);
        let m = Material::read(&self.source, &path)?;
        Ok(MaterialInfo::from_material(&path, m))
    }

    /// A texture decoded to RGBA8, its largest mip no wider or taller than
    /// `max_size`.
    pub fn texture(&self, path: &str, kind: TextureKind, max_size: u32) -> Result<Rgba> {
        let gloss = kind.has_gloss();
        let t = (self.textures).read(&self.source, path, gloss, max_size)?;
        texture::decode(&t, kind, max_size)
    }

    /// The LayerBlend hue-shift lookup table (8 × 8 × 16 RGB): two 8³ colour
    /// cubes stacked in depth, the first for positive, the second for
    /// negative shifts. The HueAoLum map's `.x` blends towards it.
    pub fn hue_lut(&self) -> Result<Volume> {
        let bytes = self.source.read(HUE_LUT)?;
        texture::decode_volume(&bytes)
    }
}

/// What [`Assets::motion`] lays a clip over, read once for many of them.
pub struct MotionReader<'a> {
    assets: &'a Assets,
    skeleton: sc_extract::Skeleton,
    stance: Option<sc_extract::AnimationClip>,
    idle: Option<sc_extract::AnimationClip>,
}

/// Some moments of an animation, from [`MotionReader::moments`].
pub struct Moments {
    /// The clip's name in its file.
    pub clip: String,
    /// When each is, in [`Assets::motion`] of the same clip.
    pub seconds: Vec<f32>,
    /// One frame for each; it has no pace.
    pub poses: Motion,
}

impl MotionReader<'_> {
    /// Its bones are in the order the poses have them.
    pub fn skeleton(&self) -> &sc_extract::Skeleton {
        &self.skeleton
    }

    /// At most `most` moments of each clip in a `.caf` or `.dba`, about `apart` seconds from each other.
    pub fn moments(&self, file: &str, apart: f32, most: usize) -> Result<Vec<Moments>> {
        let clips = sc_extract::AnimationClips::read(&self.assets.source, file)?.clips;
        let read = |clip: sc_extract::AnimationClip| {
            let name = clip.name.clone();
            let (base, top) = match &self.idle {
                Some(idle) if motion::is_partial(&clip, &self.skeleton) => {
                    (idle.clone(), Some(clip))
                }
                _ => (clip, None),
            };
            let layers = motion::Layers::new(&self.skeleton, self.stance.clone(), base, top);
            let (seconds, poses) = motion::moments(&self.skeleton, &layers, apart, most);
            Moments {
                clip: name,
                seconds,
                poses,
            }
        };
        Ok(clips.into_iter().map(read).collect())
    }
}

const HUE_LUT: &str = r"Engine\EngineAssets\Textures\layerblendHueLUT.dds";

/// A skeleton bone in the model's space.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct BoneInfo {
    pub name: String,
    pub parent: Option<u32>,
    pub position: [f32; 3],
    /// Quaternion `(x, y, z, w)`.
    pub rotation: [f32; 4],
}

/// One animation of a chain ([`Assets::motion_chain`]).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct MotionStep {
    /// A `.caf`, as for [`Assets::motion`].
    pub clip: String,
    /// One laid on top for the upper body.
    pub over: Option<String>,
    /// Seconds into the clip where it begins.
    pub start: f32,
    /// Seconds it plays, going into the next one included; past the clip's end
    /// it starts over.
    pub length: f32,
    /// Seconds it takes to go over into the next one, at most half of either.
    pub blend: f32,
}

/// An animation played on a skeleton: every bone at every frame.
pub struct Motion {
    pub fps: u32,
    pub frames: u32,
    pub bones: u32,
    /// Position and rotation `(x, y, z, w)` in the model's space, bone after
    /// bone in the skeleton's order, frame after frame.
    pub data: Vec<f32>,
}

impl Motion {
    /// Numbers per bone.
    pub const STRIDE: usize = 7;
}

/// A `.mtl` file as the renderer consumes it.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct MaterialInfo {
    pub path: String,
    pub submaterials: Vec<SubMaterialInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SubMaterialInfo {
    pub name: String,
    pub shader: String,
    pub features: Vec<String>,
    pub diffuse: [f32; 3],
    pub specular: [f32; 3],
    pub emissive: [f32; 3],
    /// How strongly a lamp linked to the model makes this glow
    /// (`ContainerLamp.glow`); 0 for a material no lamp drives.
    pub linked_glow: f32,
    pub opacity: f32,
    pub shininess: f32,
    pub alpha_test: f32,
    pub textures: Vec<TextureSlot>,
    pub layers: Vec<LayerInfo>,
    pub params: Vec<(String, String)>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct TextureSlot {
    pub slot: String,
    pub file: String,
    pub tiling: [f32; 2],
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct LayerInfo {
    pub name: String,
    pub path: String,
    pub submaterial: String,
    pub tint: [f32; 3],
    pub wear_tint: [f32; 3],
    pub gloss_mult: f32,
    pub wear_gloss: f32,
    pub uv_tiling: f32,
    pub palette_tint: u8,
}

/// The engine's factor for a linked lamp's glow: nothing without the flag,
/// and twice as much with a base texture.
fn linked_glow(flags: u32, textures: &[sc_extract::MaterialTexture]) -> f32 {
    const LINKED: u32 = 0x8000;
    let textured = textures
        .iter()
        .any(|t| t.slot == "TexSlot1" && !t.file.is_empty());
    match flags & LINKED {
        0 => 0.0,
        _ if textured => 2.0,
        _ => 1.0,
    }
}

impl MaterialInfo {
    fn from_material(path: &str, m: Material) -> Self {
        Self {
            path: path.to_string(),
            submaterials: m
                .submaterials
                .into_iter()
                .map(|s| SubMaterialInfo {
                    name: s.name,
                    shader: s.shader,
                    features: s.features,
                    diffuse: s.diffuse,
                    specular: s.specular,
                    emissive: s.emissive,
                    linked_glow: linked_glow(s.flags, &s.textures),
                    opacity: s.opacity,
                    shininess: s.shininess,
                    alpha_test: s.alpha_test,
                    textures: s
                        .textures
                        .into_iter()
                        .map(|t| TextureSlot {
                            slot: t.slot,
                            file: t.file,
                            tiling: t.tiling,
                        })
                        .collect(),
                    layers: s
                        .layers
                        .into_iter()
                        .map(|l| LayerInfo {
                            name: l.name,
                            path: l.path,
                            submaterial: l.submaterial,
                            tint: l.tint,
                            wear_tint: l.wear_tint,
                            gloss_mult: l.gloss_mult,
                            wear_gloss: l.wear_gloss,
                            uv_tiling: l.uv_tiling,
                            palette_tint: l.palette_tint,
                        })
                        .collect(),
                    params: s.params,
                })
                .collect(),
        }
    }
}
