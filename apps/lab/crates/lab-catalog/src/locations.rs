//! The game locations a ship can be shown in, read from their object
//! containers: their lamps and baked panoramas.
//!
//! The reader is here to try the idea out. It is game knowledge, so it
//! belongs in sc-holotable once it has settled.

use sc_extract::object_container::{self, Socpak, XmlNode};
use sc_render::{Assets, Location, LocationLight, Room, Star, SurroundingsRef};

use crate::{Error, Result};

/// A curated spot: under one panorama of a container.
struct Place {
    id: &'static str,
    label: &'static str,
    container: &'static str,
    /// The name of the probe that holds the panorama.
    probe: &'static str,
    /// The room around the probe; `None` in space. Measured from the meshes
    /// placed in the container (the probe's own box is where its light
    /// applies, and is larger).
    room: Option<Room>,
    star: Option<Star>,
}

/// The star as the game's own frames have it in deep space (StarBreaker's
/// captures, with the direction they had). It is in no container. Measured in
/// one system only; in Pyro it is assumed.
const STAR: Star = Star {
    direction: [0.585, 0.731, 0.351],
    color: [1.162, 1.034, 0.822],
};

const PLACES: &[Place] = &[
    Place {
        id: "hangar",
        label: "Hangar",
        container: "objectcontainers/pu/loc/mod/common/hangar/util_a/hangar_xltop_001.socpak",
        probe: "cm_hangar_xltop_main_probe-001",
        room: Some(Room {
            min: [-174.0, -250.0, -46.25],
            max: [49.0, 79.5, 71.6],
        }),
        star: None,
    },
    Place {
        id: "selfland",
        label: "Self-Land hangar",
        container: "objectcontainers/pu/hangars/selfland/hangar_selfland_single.socpak",
        probe: "global_probe",
        room: Some(Room {
            min: [-34.5, -63.0, -18.0],
            max: [26.5, 58.5, 19.0],
        }),
        star: None,
    },
    Place {
        id: "aeroview",
        label: "Aeroview hangar",
        container: "objectcontainers/pu/hangars/aeroview/hangar_aeroview_single.socpak",
        probe: "Probe_HangarMain",
        room: Some(Room {
            min: [-35.5, -73.0, -17.0],
            max: [35.5, 70.5, 13.5],
        }),
        star: None,
    },
    Place {
        id: "idris",
        label: "Idris flight deck",
        container: "objectcontainers/ships/aegs/idris/base_int_hangar_main.socpak",
        probe: "aegs_idris_ld_hngr_a-001",
        room: Some(Room {
            min: [-18.0, -91.5, -5.8],
            max: [18.0, 9.4, 5.5],
        }),
        star: None,
    },
    Place {
        id: "stanton-space",
        label: "Space near ArcCorp",
        container: "objectcontainers/pu/system/stanton/lagrangepoints/stanton3_l1.socpak",
        probe: "cm_lagrange_s3_l1_cubemap-002",
        room: None,
        star: Some(STAR),
    },
    Place {
        id: "pyro-space",
        label: "Space in Pyro",
        container: "objectcontainers/pu/system/pyro/lagrangepoints/pyro5_l2.socpak",
        probe: "cm_pyro5_l2_stn_ext_bkd-001",
        room: None,
        star: Some(STAR),
    },
];

/// Lamps past the strongest few add little and cost shader time.
const MOST_LIGHTS: usize = 4;
/// A lamp weaker than this share of the strongest is left out.
const LEAST_SHARE: f32 = 0.02;

/// Every location's id and label.
pub fn locations() -> Vec<(String, String)> {
    PLACES
        .iter()
        .map(|p| (p.id.to_string(), p.label.to_string()))
        .collect()
}

/// The light at the location called `id`.
pub fn location(assets: &Assets, id: &str) -> Result<Location> {
    let place = PLACES
        .iter()
        .find(|p| p.id == id)
        .ok_or_else(|| Error::Catalog(format!("no location {id}")))?;
    let missing = |what: &str| Error::Catalog(format!("{}: no {what}", place.container));
    let mut pak = Socpak::open(assets.source().read_data(place.container)?)?;
    let names: Vec<String> = (0..pak.len())
        .map(|i| pak.name(i).unwrap_or_default().replace('\\', "/"))
        .collect();
    let mut found = Found::default();
    for (i, name) in names.iter().enumerate() {
        if name.to_ascii_lowercase().ends_with(".soc") {
            for root in documents(&pak.read(i)?) {
                read_lights(&root, place.probe, &mut found);
            }
        }
    }
    let probe = found.probe.ok_or_else(|| missing(place.probe))?;
    // The path is the game's own or the source picture's; the container holds
    // the end of it.
    let texture = probe.texture.replace('\\', "/").to_ascii_lowercase();
    let texture = texture.trim_end_matches(".tif").trim_end_matches(".dds");
    let file = names
        .into_iter()
        .find(|n| {
            let n = n.to_ascii_lowercase();
            n.strip_suffix(".dds")
                .is_some_and(|n| texture.ends_with(&format!("/{n}")))
        })
        .ok_or_else(|| missing("panorama file"))?;
    Ok(Location {
        id: place.id.into(),
        label: place.label.into(),
        star: place.star,
        lights: strongest(&found.lamps, &probe, place.room.map_or(0.0, |r| -r.min[2])),
        surroundings: SurroundingsRef {
            container: place.container.into(),
            file,
            intensity: probe.intensity,
            room: place.room,
        },
    })
}

/// Every CryXML document in a `.soc`.
fn documents(soc: &[u8]) -> Vec<XmlNode> {
    const MAGIC: &[u8] = b"CryXmlB";
    soc.windows(MAGIC.len())
        .enumerate()
        .filter(|(_, w)| *w == MAGIC)
        .filter_map(|(at, _)| object_container::decode(&soc[at..]).ok().flatten())
        .collect()
}

/// A lamp as authored, in the container's frame.
struct Lamp {
    name: String,
    position: [f64; 3],
    /// The way a projector shines, and its full angle in degrees.
    beam: Option<([f32; 3], f32)>,
    color: [f32; 3],
    intensity: f32,
    range: f32,
    bulb: f32,
}

struct Probe {
    position: [f64; 3],
    /// Its axes, which are the panorama's.
    turn: [f32; 4],
    intensity: f32,
    texture: String,
}

#[derive(Default)]
struct Found {
    lamps: Vec<Lamp>,
    probe: Option<Probe>,
}

/// The lamps and the wanted probe of one document. They are baked into the
/// light groups, or entities of their own in the older containers.
fn read_lights(root: &XmlNode, probe_name: &str, found: &mut Found) {
    for entity in root.descendants().filter(|n| n.tag == "Entity") {
        let base: [f64; 3] = numbers(entity.attr("Pos")).unwrap_or_default();
        let turn: [f32; 4] = numbers(entity.attr("Rotate")).unwrap_or(UNTURNED);
        if matches!(
            entity.attr("EntityClass"),
            Some("Light" | "EnvironmentLight")
        ) {
            read_light(entity, probe_name, base, turn, found);
            continue;
        }
        let Some(baked) = entity.descendants().find(|n| n.tag == "BakedInLights") else {
            continue;
        };
        for node in &baked.children {
            let form = node.children_named("RelativeXForm").next();
            let offset = numbers(form.and_then(|f| f.attr("translation"))).unwrap_or_default();
            let own = numbers(form.and_then(|f| f.attr("rotation"))).unwrap_or(UNTURNED);
            let moved = rotate(turn, offset);
            let position = std::array::from_fn(|i| base[i] + f64::from(moved[i]));
            read_light(node, probe_name, position, multiply(turn, own), found);
        }
    }
}

fn read_light(
    node: &XmlNode,
    probe_name: &str,
    position: [f64; 3],
    turn: [f32; 4],
    found: &mut Found,
) {
    let find = |tag: &str| node.descendants().find(|n| n.tag == tag);
    let name = node.attr("Name").unwrap_or_default();
    if name.eq_ignore_ascii_case(probe_name) {
        found.probe = Some(Probe {
            position,
            turn,
            intensity: number(find("defaultState").and_then(|n| n.attr("intensity"))),
            texture: find("miscParams")
                .and_then(|n| n.attr("cubemapTexture"))
                .unwrap_or_default()
                .to_string(),
        });
    }
    if let Some(light) = find("EntityComponentLight")
        && let Some(mut lamp) = read_lamp(light, position)
    {
        lamp.name = name.to_string();
        if let Some((direction, _)) = &mut lamp.beam {
            *direction = rotate(turn, [1.0, 0.0, 0.0]);
        }
        found.lamps.push(lamp);
    }
}

/// `None` for a lamp that is off, or that only scales the ambient light.
fn read_lamp(light: &XmlNode, position: [f64; 3]) -> Option<Lamp> {
    let child = |tag: &str| light.children.iter().find(|n| n.tag == tag);
    let state = child("defaultState")?;
    let intensity = number(state.attr("intensity"));
    let kind = light.attr("lightType").unwrap_or_default();
    if intensity <= 0.0 || matches!(kind, "Ambient" | "Directional") {
        return None;
    }
    let color = if light.attr("useTemperature") == Some("1") {
        temperature(number(state.attr("temperature")))
    } else {
        let c = state.children_named("color").next();
        ["r", "g", "b"].map(|k| number(c.and_then(|c| c.attr(k))))
    };
    let size = |k: &str| number(child("sizeParams").and_then(|n| n.attr(k)));
    let mut bulb = size("bulbRadius").max(0.002);
    let beam = (kind != "Omni" && kind != "SoftOmni").then(|| {
        let fov = number(child("projectorParams").and_then(|n| n.attr("FOV"))).clamp(1.0, 178.0);
        if kind == "Projector" {
            bulb /= (fov / 2.0).to_radians().tan();
        } else {
            bulb = (size("planeWidth") + size("planeHeight")) / 4.0;
        }
        ([0.0; 3], fov)
    });
    Some(Lamp {
        name: String::new(),
        position,
        beam,
        color,
        intensity,
        range: size("lightRadius"),
        bulb,
    })
}

/// The lamps that light the spot `height` below the probe, strongest first.
/// A ship is wide, so a beam counts when it passes a few metres above the
/// floor there.
fn strongest(lamps: &[Lamp], probe: &Probe, height: f32) -> Vec<LocationLight> {
    let [w, x, y, z] = probe.turn;
    let back = [w, -x, -y, -z];
    // Into the panorama's axes, from the spot.
    let place = |l: &Lamp| -> [f32; 3] {
        let from: [f32; 3] = std::array::from_fn(|i| (l.position[i] - probe.position[i]) as f32);
        let at = rotate(back, from);
        [at[0], at[1], at[2] + height]
    };
    let mut lit: Vec<(f32, &Lamp)> = lamps
        .iter()
        .filter_map(|l| {
            let at = place(l);
            let away = [-at[0], -at[1], 3.0 - at[2]];
            let distance = dot(away, away).sqrt().max(1e-3);
            let inside = l.beam.is_none_or(|(way, fov)| {
                dot(rotate(back, way), away) / distance > (fov / 2.0).to_radians().cos()
            });
            let fade = ((1.0 - distance / l.range) * 5.0).clamp(0.0, 1.0);
            let brightest = l.color.into_iter().fold(0.0, f32::max);
            let strength = brightest * l.intensity * (fade / distance.max(l.bulb)).powi(2);
            (inside && strength > 0.0).then_some((strength, l))
        })
        .collect();
    lit.sort_by(|a, b| b.0.total_cmp(&a.0));
    let least = lit.first().map_or(0.0, |l| l.0 * LEAST_SHARE);
    lit.into_iter()
        .take_while(|l| l.0 >= least)
        .take(MOST_LIGHTS)
        .map(|(_, l)| LocationLight {
            name: l.name.clone(),
            position: place(l),
            color: l.color,
            intensity: l.intensity,
            range: l.range,
            bulb_radius: l.bulb,
        })
        .collect()
}

fn number(v: Option<&str>) -> f32 {
    v.and_then(|v| v.trim().parse().ok()).unwrap_or(0.0)
}

fn numbers<T: std::str::FromStr, const N: usize>(v: Option<&str>) -> Option<[T; N]> {
    let list: Vec<T> = v?.split(',').map_while(|p| p.trim().parse().ok()).collect();
    list.try_into().ok()
}

/// The quaternion (w, x, y, z) that turns nothing.
const UNTURNED: [f32; 4] = [1.0, 0.0, 0.0, 0.0];

/// First `b`, then `a`.
fn multiply(a: [f32; 4], b: [f32; 4]) -> [f32; 4] {
    let ([aw, ax, ay, az], [bw, bx, by, bz]) = (a, b);
    [
        aw * bw - ax * bx - ay * by - az * bz,
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
    ]
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a.iter().zip(b).map(|(a, b)| a * b).sum()
}

/// `v` turned by the quaternion (w, x, y, z).
fn rotate([w, x, y, z]: [f32; 4], v: [f32; 3]) -> [f32; 3] {
    let cross = |a: [f32; 3], b: [f32; 3]| {
        [
            a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0],
        ]
    };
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

    fn lamp(position: [f64; 3], beam: Option<([f32; 3], f32)>, intensity: f32) -> Lamp {
        Lamp {
            name: String::new(),
            position,
            beam,
            color: [1.0; 3],
            intensity,
            range: 100.0,
            bulb: 0.1,
        }
    }

    #[test]
    fn a_projector_shines_along_its_x_axis() {
        // The hangar's key light on the +x side: it leans down and to -x.
        let way = rotate([0.0, -0.461_748_84, 0.0, 0.887_010_7], [1.0, 0.0, 0.0]);
        assert!((way[0] + 0.574).abs() < 1e-3 && (way[2] + 0.819).abs() < 1e-3);
    }

    #[test]
    fn only_lamps_that_reach_the_spot_count_strongest_first() {
        let down = [0.0, 0.0, -1.0];
        let lamps = [
            lamp([0.0, 0.0, 20.0], Some((down, 60.0)), 1.0),
            lamp([0.0, 0.0, 20.0], Some((down, 60.0)), 5.0),
            lamp([0.0, 0.0, 20.0], Some(([0.0, 0.0, 1.0], 60.0)), 50.0),
            lamp([0.0, 0.0, 400.0], None, 50.0),
        ];
        let lit = strongest(&lamps, &probe(UNTURNED), 0.0);
        assert_eq!(
            lit.iter().map(|l| l.intensity).collect::<Vec<_>>(),
            [5.0, 1.0]
        );
    }

    fn probe(turn: [f32; 4]) -> Probe {
        Probe {
            position: [0.0; 3],
            turn,
            intensity: 1.0,
            texture: String::new(),
        }
    }

    #[test]
    fn lamps_are_placed_in_the_probes_axes_above_the_floor() {
        // A quarter turn about z: the probe's x is the container's y.
        let half = std::f32::consts::FRAC_1_SQRT_2;
        let turned = probe([half, 0.0, 0.0, half]);
        let lit = strongest(&[lamp([0.0, 5.0, 1.0], None, 1.0)], &turned, 4.0);
        let at = lit[0].position;
        assert!((at[0] - 5.0).abs() < 1e-4 && at[1].abs() < 1e-4 && (at[2] - 5.0).abs() < 1e-4);
    }

    #[test]
    fn two_turns_make_one() {
        let (a, b) = ([0.5, 0.5, -0.5, 0.5], [0.8, 0.0, 0.6, 0.0]);
        let v = [1.0, 2.0, 3.0];
        let (one, two) = (rotate(multiply(a, b), v), rotate(a, rotate(b, v)));
        assert!((0..3).all(|i| (one[i] - two[i]).abs() < 1e-5));
    }
}
