//! A place to show a ship in: the light of one of the game's locations.
//! [`Location`] says which lamps reach the spot and names the panorama the
//! game baked there; [`Assets::surroundings`] decodes that panorama.

use image_dds::ddsfile::Dds;
use sc_extract::object_container::Socpak;
use serde::Serialize;

use crate::{Assets, Error, Result};

/// The light at one spot of a location. Positions are metres from the spot
/// on the floor where the ship stands, in space from the ship's middle; x
/// right, y forward, z up.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Location {
    pub id: String,
    pub label: String,
    pub surroundings: SurroundingsRef,
    /// The lamps that reach the spot, strongest there first.
    pub lights: Vec<LocationLight>,
    /// The system's star, where it shines in.
    pub star: Option<Star>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Star {
    /// Towards the star.
    pub direction: [f32; 3],
    /// Linear RGB, what a white surface facing it reflects.
    pub color: [f32; 3],
}

/// Where a baked panorama is: a file inside an object container.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SurroundingsRef {
    /// The `.socpak`'s p4k path.
    pub container: String,
    /// The `_cm.dds` in it.
    pub file: String,
    /// What the light it gives is scaled by; the picture itself is not.
    pub intensity: f32,
    /// The room it shows; `None` in space.
    pub room: Option<Room>,
}

/// A room as a box, metres from where its panorama was captured.
#[derive(Debug, Clone, Copy, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Room {
    /// The left and back walls and the floor.
    pub min: [f32; 3],
    /// The right and front walls and the ceiling.
    pub max: [f32; 3],
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct LocationLight {
    pub name: String,
    pub position: [f32; 3],
    /// Linear RGB.
    pub color: [f32; 3],
    pub intensity: f32,
    /// Nothing is lit beyond it.
    pub range: f32,
    /// Within this distance the light gets no stronger.
    pub bulb_radius: f32,
}

/// A panorama as an equirectangular image: linear RGBA half floats, row by
/// row from the bottom, laid out as three.js reads one, with y up. A
/// direction (x, y, z) of the location is (x, z, -y) there.
pub struct Surroundings {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl Assets {
    /// The panorama a [`SurroundingsRef`] names.
    pub fn surroundings(&self, container: &str, file: &str) -> Result<Surroundings> {
        let mut pak = Socpak::open(self.source().read_data(container)?)?;
        let entry = (0..pak.len())
            .find(|&i| {
                pak.name(i)
                    .is_some_and(|n| n.replace('\\', "/").eq_ignore_ascii_case(file))
            })
            .ok_or_else(|| Error::Decode(format!("{container}: no {file}")))?;
        unwrap_cube(&pak.read(entry)?)
    }
}

/// A cube-map DDS as an equirectangular image, four face widths around.
fn unwrap_cube(dds: &[u8]) -> Result<Surroundings> {
    let failed = |e: &dyn std::fmt::Display| Error::Decode(e.to_string());
    let dds = Dds::read(dds).map_err(|e| failed(&e))?;
    let cube = image_dds::Surface::from_dds(&dds)
        .map_err(|e| failed(&e))?
        .decode_layers_mipmaps_rgbaf32(0..6, 0..1)
        .map_err(|e| failed(&e))?;
    let size = cube.width as usize;
    let faces: Vec<&[f32]> = (0..6).filter_map(|f| cube.get(f, 0, 0)).collect();
    if faces.len() != 6 || faces.iter().any(|f| f.len() < size * size * 4) {
        return Err(Error::Decode("not a whole cube map".into()));
    }
    let (width, height) = (size * 4, size * 2);
    let mut data = Vec::with_capacity(width * height * 8);
    for row in 0..height {
        let elevation = ((row as f32 + 0.5) / height as f32 - 0.5) * std::f32::consts::PI;
        for column in 0..width {
            let around = ((column as f32 + 0.5) / width as f32 - 0.5) * std::f32::consts::TAU;
            let level = elevation.cos();
            // Three's direction (x, y up, z); the location's is (x, -z, y).
            let (x, z) = (level * around.cos(), level * around.sin());
            for value in sample(&faces, size, [x, -z, elevation.sin()]) {
                data.extend(half::f16::from_f32(value).to_le_bytes());
            }
        }
    }
    Ok(Surroundings {
        width: width as u32,
        height: height as u32,
        data,
    })
}

/// The texels around direction `d`, blended within their face. The faces are
/// +x, -x, +y, -y, +z, -z as Direct3D orients them.
fn sample(faces: &[&[f32]], size: usize, d: [f32; 3]) -> [f32; 4] {
    let [x, y, z] = d;
    let (ax, ay, az) = (x.abs(), y.abs(), z.abs());
    let (face, major, across, down) = if ax >= ay && ax >= az {
        if x > 0.0 {
            (0, ax, -z, -y)
        } else {
            (1, ax, z, -y)
        }
    } else if ay >= az {
        if y > 0.0 {
            (2, ay, x, z)
        } else {
            (3, ay, x, -z)
        }
    } else if z > 0.0 {
        (4, az, x, -y)
    } else {
        (5, az, -x, -y)
    };
    let last = (size - 1) as f32;
    let texel = |v: f32| ((v / major + 1.0) * 0.5 * size as f32 - 0.5).clamp(0.0, last);
    let (u, v) = (texel(across), texel(down));
    let (left, top) = (u as usize, v as usize);
    let (right, bottom) = ((left + 1).min(size - 1), (top + 1).min(size - 1));
    let (fu, fv) = (u.fract(), v.fract());
    let at = |col: usize, row: usize, c: usize| faces[face][(row * size + col) * 4 + c];
    std::array::from_fn(|c| {
        if c == 3 {
            return 1.0;
        }
        let upper = at(left, top, c) * (1.0 - fu) + at(right, top, c) * fu;
        let lower = at(left, bottom, c) * (1.0 - fu) + at(right, bottom, c) * fu;
        upper * (1.0 - fv) + lower * fv
    })
}

#[cfg(test)]
mod tests {
    use super::sample;

    #[test]
    fn each_axis_reads_its_own_face() {
        // Every face a plain colour: its own number.
        let faces: Vec<Vec<f32>> = (0..6).map(|f| vec![f as f32; 4 * 4 * 4]).collect();
        let faces: Vec<&[f32]> = faces.iter().map(Vec::as_slice).collect();
        let axes = [
            [1.0, 0.0, 0.0],
            [-1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, -1.0, 0.0],
            [0.0, 0.0, 1.0],
            [0.0, 0.0, -1.0],
        ];
        for (face, d) in axes.into_iter().enumerate() {
            assert_eq!(sample(&faces, 4, d)[0], face as f32);
        }
    }

    #[test]
    fn a_face_is_oriented_as_direct3d_does() {
        // One bright texel, first column of the first row of each face.
        let mut lit = vec![0.0; 4 * 4 * 4];
        lit[0] = 1.0;
        let faces = [lit.as_slice(); 6];
        let corners = [
            [1.0, 0.75, 0.75],
            [-1.0, 0.75, -0.75],
            [-0.75, 1.0, -0.75],
            [-0.75, -1.0, 0.75],
            [-0.75, 0.75, 1.0],
            [0.75, 0.75, -1.0],
        ];
        for d in corners {
            assert_eq!(sample(&faces, 4, d)[0], 1.0, "{d:?}");
        }
    }
}
