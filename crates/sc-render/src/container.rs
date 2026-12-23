//! A room of the game as one object container has it: the models placed in it
//! and its lamps, with their own values. Nothing is chosen here; a stage says
//! which lamps shine and where the figure stands (`stage.ts`).

use std::collections::HashMap;

use sc_extract::generated::ELightType;
use sc_extract::object_container::{self, Socpak, XmlNode};
use sc_extract::{ContainerLights, Lamp};
use serde::Serialize;

use crate::{Assets, Result};

/// What an object container places, in its own frame: metres, z up.
#[derive(Debug, Clone, Default, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ContainerScene {
    pub pieces: Vec<PlacedPiece>,
    /// Every lamp that can shine, whether or not it is on when the place loads.
    pub lamps: Vec<ContainerLamp>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct PlacedPiece {
    pub geometry: String,
    /// Drawn instead of the geometry's own.
    pub material: Option<String>,
    /// 3 x 4, row by row.
    pub transform: [[f32; 4]; 3],
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ContainerLamp {
    pub name: String,
    pub position: [f32; 3],
    /// The way a projector shines; `None` for a lamp that shines all around.
    pub direction: Option<[f32; 3]>,
    /// A projector's full angle, degrees.
    pub angle: f32,
    /// Linear RGB.
    pub color: [f32; 3],
    pub intensity: f32,
    /// Nothing is lit beyond it.
    pub range: f32,
    /// Within this distance the light gets no stronger.
    pub bulb_radius: f32,
    /// The picture a projector throws.
    pub texture: Option<String>,
    pub casts_shadows: bool,
    /// False for a lamp that only makes its `linked_piece` shine, or the fog.
    pub lights_objects: bool,
    /// Nothing is lit outside it.
    pub clip: Option<ClipBox>,
    /// The piece whose panels shine with the lamp, by its place in `pieces`.
    pub linked_piece: Option<u32>,
    /// How brightly they do, linear RGB in the lamps' units; the material
    /// says how much of it shows (`SubMaterialInfo.linked_glow`).
    pub glow: [f32; 3],
}

/// A box a lamp's light stays in, fading towards its sides.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ClipBox {
    /// 3 x 4, row by row: the container's frame to the box's own, 0 to 1 in each direction.
    pub to_box: [[f32; 4]; 3],
    /// The light is whole between these.
    pub fade_min: [f32; 3],
    pub fade_max: [f32; 3],
}

impl ContainerLamp {
    /// `None` for a lamp without strength, or one that only scales the ambient
    /// light. The container's lights do not say whether a lamp casts shadows;
    /// [`Assets::container_scene`] adds that.
    pub fn new(l: &Lamp) -> Option<Self> {
        let state = &l.default;
        let shines = !matches!(l.kind, ELightType::Ambient | ELightType::Unrecognized(_));
        if state.intensity <= 0.0 || !shines {
            return None;
        }
        let omni = matches!(l.kind, ELightType::Omni | ELightType::SoftOmni);
        let angle = l.fov.clamp(1.0, 178.0);
        let mut bulb_radius = l.bulb_radius.max(0.002);
        if l.kind == ELightType::Projector {
            bulb_radius /= (angle / 2.0).to_radians().tan();
        } else if !omni {
            bulb_radius = (l.plane[0] + l.plane[1]) / 4.0;
        }
        Some(Self {
            name: l.name.clone(),
            position: l.position.map(|v| v as f32),
            direction: (!omni).then(|| rotate(l.rotation, [1.0, 0.0, 0.0])),
            angle,
            color: if l.use_temperature {
                temperature(state.temperature)
            } else {
                state.color
            },
            intensity: state.intensity,
            range: l.radius,
            bulb_radius,
            texture: l.texture.clone().filter(|t| !t.is_empty()),
            casts_shadows: false,
            lights_objects: true,
            clip: None,
            linked_piece: None,
            glow: [0.0; 3],
        })
    }

    /// What the lamp gives a model linked to it: its colour by the solid angle
    /// it shines into, the way the engine works it out (StarBreaker,
    /// `docs/engine-light-ambient-exposure-rule.md`, section 4), as a share of
    /// all directions: against a screenshot of the character creator the
    /// document's figure is 13 times too bright, which is that 4 pi.
    fn linked_light(&self, l: &Lamp) -> [f32; 3] {
        use std::f32::consts::PI;
        let bulb = l.bulb_radius.max(0.002);
        let geometry = match l.kind {
            ELightType::Omni | ELightType::SoftOmni => (1.0 + bulb).powi(2),
            ELightType::Projector => {
                let half = (self.angle / 2.0).min(87.5).to_radians();
                let textured = if self.texture.is_some() { 0.5 } else { 1.0 };
                half.sin().powi(2).asin() / PI * (1.0 + bulb).powi(2) * textured
            }
            _ => {
                let [w, h] = l.plane.map(|side| side.max(0.004));
                w * h * (1.0 + 4.0 / (w + h)).powi(2) / (4.0 * PI)
            }
        };
        self.color.map(|c| c * self.intensity * geometry)
    }
}

impl Assets {
    /// The models and lamps an object container places, by its p4k path.
    /// Models the container holds itself (drawn in the game's editor) are left out.
    pub fn container_scene(&self, container: &str) -> Result<ContainerScene> {
        let mut pak = Socpak::open(self.source().read_data(container)?)?;
        let mut scene = ContainerScene::default();
        for i in 0..pak.len() {
            let name = pak.name(i).unwrap_or_default().to_ascii_lowercase();
            if !name.ends_with(".soc") {
                continue;
            }
            let soc = pak.read(i)?;
            // A lamp's link counts every object of its file, also those left out.
            let mut kept = Vec::new();
            for placed in object_container::included_objects(&soc)? {
                for o in &placed.objects {
                    let geometry = placed
                        .geometry
                        .get(o.geometry)
                        .map(|g| g.replace("//", "/"));
                    let geometry =
                        geometry.filter(|g| !g.to_ascii_lowercase().contains("objectcontainers/"));
                    kept.push(geometry.as_ref().map(|_| scene.pieces.len() as u32));
                    scene.pieces.extend(geometry.map(|geometry| PlacedPiece {
                        geometry,
                        material: o.material.and_then(|m| placed.materials.get(m).cloned()),
                        transform: o.transform,
                    }));
                }
            }
            if let Some(root) = object_container::decode(&soc)? {
                let extras = extras(&root);
                let lights = ContainerLights::read(&root);
                scene.lamps.extend(lights.lamps.iter().filter_map(|l| {
                    let mut lamp = ContainerLamp::new(l)?;
                    let extra = extras.get(l.name.as_str()).copied().unwrap_or_default();
                    lamp.casts_shadows = extra.shadows;
                    lamp.lights_objects = extra.lights_objects;
                    lamp.clip = extra.clip.and_then(|c| c.placed(l));
                    lamp.linked_piece = extra.linked.and_then(|i| *kept.get(i)?);
                    if lamp.linked_piece.is_some() {
                        lamp.glow = lamp.linked_light(l).map(|c| c * extra.glow);
                    }
                    Some(lamp)
                }));
            }
        }
        Ok(scene)
    }
}

/// What the container's lights leave out of a lamp.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Extra {
    shadows: bool,
    lights_objects: bool,
    clip: Option<Clip>,
    /// The object it is linked to, by its place in the file.
    linked: Option<usize>,
    /// `glowMultiplier`.
    glow: f32,
}

impl Default for Extra {
    fn default() -> Self {
        Self {
            shadows: false,
            lights_objects: true,
            clip: None,
            linked: None,
            glow: 1.0,
        }
    }
}

/// A lamp's box and the lamp itself, both in the frame of the lamp's group.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Clip {
    edges: [[f32; 3]; 3],
    corner: [f32; 3],
    fade_min: [f32; 3],
    fade_max: [f32; 3],
    position: [f32; 3],
    rotation: [f32; 4],
}

impl Clip {
    /// Of a lamp that asks for a box and has one.
    fn read(lamp: &XmlNode) -> Option<Self> {
        let child = |tag: &str| lamp.children.iter().find(|n| n.tag == tag);
        lamp.descendants()
            .find(|n| n.attr("useClipBox") == Some("1"))?;
        let bounds = child("RelativeClipBounds")?;
        let fade = child("ClipFadeAABB")?;
        let place = child("RelativeXForm")?;
        Some(Self {
            edges: [
                numbers(bounds.attr("col0")?)?,
                numbers(bounds.attr("col1")?)?,
                numbers(bounds.attr("col2")?)?,
            ],
            corner: numbers(bounds.attr("col3")?)?,
            fade_min: numbers(fade.attr("min")?)?,
            fade_max: numbers(fade.attr("max")?)?,
            position: numbers(place.attr("translation")?)?,
            rotation: numbers(place.attr("rotation")?)?,
        })
    }

    /// The box where `lamp` stands in the container. `None` for a flat box.
    fn placed(&self, lamp: &Lamp) -> Option<ClipBox> {
        let [w, x, y, z] = lamp.rotation;
        let at = lamp.position.map(|v| v as f32);
        // Container to lamp to group, less the box's corner.
        let to_group = |v: [f32; 3]| rotate(self.rotation, rotate([w, -x, -y, -z], v));
        let turned = to_group(at);
        let origin: [f32; 3] =
            std::array::from_fn(|i| self.position[i] - self.corner[i] - turned[i]);
        let [a, b, c] = self.edges;
        let volume = dot(a, cross(b, c));
        if volume.abs() < 1e-9 {
            return None;
        }
        let axes = [cross(b, c), cross(c, a), cross(a, b)].map(|n| n.map(|v| v / volume));
        let columns = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]].map(to_group);
        Some(ClipBox {
            to_box: axes.map(|n| {
                let [x, y, z] = columns.map(|c| dot(n, c));
                [x, y, z, dot(n, origin)]
            }),
            fade_min: self.fade_min,
            fade_max: self.fade_max,
        })
    }
}

fn numbers<const N: usize>(text: &str) -> Option<[f32; N]> {
    let all: Vec<f32> = text
        .split(',')
        .filter_map(|v| v.trim().parse().ok())
        .collect();
    all.try_into().ok()
}

fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a.iter().zip(b).map(|(a, b)| a * b).sum()
}

/// By the lamp's name.
fn extras(root: &XmlNode) -> HashMap<&str, Extra> {
    // A group's lamps are inside it, so the innermost name wins.
    fn walk<'a>(node: &'a XmlNode, name: &'a str, out: &mut HashMap<&'a str, Extra>) {
        let name = node.attr("Name").unwrap_or(name);
        if let Some(casts) = node.attr("shadowCasting") {
            out.entry(name).or_default().shadows = casts == "1";
        }
        if let Some(brush) = node.attr("BrushID") {
            out.entry(name).or_default().linked = brush.parse().ok();
        }
        if let Some(glow) = node.attr("glowMultiplier").and_then(|v| v.parse().ok()) {
            out.entry(name).or_default().glow = glow;
        }
        if let Some(lights) = node.attr("affectsObjects") {
            out.entry(name).or_default().lights_objects = lights != "0";
        }
        if let Some(clip) = Clip::read(node) {
            out.entry(name).or_default().clip = Some(clip);
        }
        for child in &node.children {
            walk(child, name, out);
        }
    }
    let mut out = HashMap::new();
    walk(root, "", &mut out);
    out
}

/// `v` turned by the quaternion (w, x, y, z).
fn rotate([w, x, y, z]: [f32; 4], v: [f32; 3]) -> [f32; 3] {
    let axis = [x, y, z];
    let t = cross(axis, v).map(|c| 2.0 * c);
    let u = cross(axis, t);
    std::array::from_fn(|i| v[i] + w * t[i] + u[i])
}

/// A colour temperature as RGB (Tanner Helland's fit, as StarBreaker uses).
fn temperature(kelvin: f32) -> [f32; 3] {
    let t = kelvin.clamp(1000.0, 40000.0) / 100.0;
    let (r, g) = if t <= 66.0 {
        (255.0, 99.470_8 * t.ln() - 161.119_57)
    } else {
        (
            329.698_73 * (t - 60.0).powf(-0.133_204_76),
            288.122_17 * (t - 60.0).powf(-0.075_514_85),
        )
    };
    let b = if t >= 66.0 {
        255.0
    } else if t <= 19.0 {
        0.0
    } else {
        138.517_73 * (t - 10.0).ln() - 305.044_8
    };
    [r, g, b].map(|c| (c / 255.0).clamp(0.0, 1.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shadow_and_link_belong_to_the_lamp_not_to_its_group() {
        let xml = br#"<Entity Name="group"><Light Name="key"><shadowParams shadowCasting="1"/></Light><Light Name="panel"><shadowParams shadowCasting="0"/><miscParams glowMultiplier="0.5"/><GeomLink BrushID="2"/></Light></Entity>"#;
        let root = object_container::decode(xml).unwrap().unwrap();
        let extras = extras(&root);
        assert!(extras["key"].shadows && extras["key"].linked.is_none());
        let panel = Extra {
            linked: Some(2),
            glow: 0.5,
            ..Extra::default()
        };
        assert_eq!(extras["panel"], panel);
        assert!(!extras.contains_key("group"));
    }

    #[test]
    fn a_clip_box_stands_with_its_lamp() {
        // The group is turned a quarter about z and stands at (5, 0, 0): its
        // x points along the container's y.
        let half = std::f32::consts::FRAC_1_SQRT_2;
        let clip = Clip {
            edges: [[2.0, 0.0, 0.0], [0.0, 4.0, 0.0], [0.0, 0.0, 1.0]],
            corner: [1.0, 0.0, 0.0],
            fade_min: [0.1; 3],
            fade_max: [0.9; 3],
            position: [3.0, 0.0, 0.0],
            rotation: [1.0, 0.0, 0.0, 0.0],
        };
        let lamp = Lamp {
            position: [5.0, 3.0, 0.0],
            rotation: [half, 0.0, 0.0, half],
            ..lamp()
        };
        let to_box = clip.placed(&lamp).unwrap().to_box;
        // Two along the group's x, one along its y: half way in, a quarter in.
        let point = [4.0, 2.0, 0.5];
        let inside = to_box.map(|r| dot([r[0], r[1], r[2]], point) + r[3]);
        for (got, want) in inside.iter().zip([0.5, 0.25, 0.5]) {
            assert!((got - want).abs() < 1e-5, "{inside:?}");
        }
    }

    #[test]
    fn only_what_shines_is_a_lamp() {
        let mut dark = lamp();
        dark.default.intensity = 0.0;
        assert!(ContainerLamp::new(&dark).is_none());
        let ambient = Lamp {
            kind: ELightType::Ambient,
            ..lamp()
        };
        assert!(ContainerLamp::new(&ambient).is_none());
    }

    #[test]
    fn a_lamp_aims_along_x_unless_it_shines_all_around() {
        // Half a right angle: the bulb's size counts as it is.
        let spot = ContainerLamp::new(&lamp()).unwrap();
        assert_eq!(spot.direction, Some([1.0, 0.0, 0.0]));
        assert!((spot.bulb_radius - 0.05).abs() < 1e-6);
        let omni = Lamp {
            kind: ELightType::Omni,
            ..lamp()
        };
        assert_eq!(ContainerLamp::new(&omni).unwrap().direction, None);
    }

    fn lamp() -> Lamp {
        let state = sc_extract::LampState {
            intensity: 1.0,
            color: [1.0; 3],
            temperature: 6500.0,
        };
        Lamp {
            name: String::new(),
            position: [0.0; 3],
            rotation: [1.0, 0.0, 0.0, 0.0],
            kind: ELightType::Projector,
            active: true,
            use_temperature: false,
            default: state,
            auxiliary: state,
            emergency: state,
            radius: 1.0,
            bulb_radius: 0.05,
            plane: [1.0; 2],
            fov: 90.0,
            texture: None,
        }
    }
}
