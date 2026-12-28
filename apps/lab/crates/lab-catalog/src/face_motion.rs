//! The game's face animations. A `_face.caf` moves no bones: its channels are
//! the controls of the head's expression rig (`CTL_C_jaw ty`), each a curve in
//! the `x` of a position track. The rig (`.RigLogic`) names the controls and
//! the joints and says which controls together switch on a corrective shape;
//! the `.dna` beside the head holds what every shape does to joints and
//! vertices, for each of the game's heads. A saved character's face is a mix
//! of them, and so are its expressions.
//!
//! Formats and maths are StarBreaker's findings (`docs/riglogic/SPEC.md` and
//! `starbreaker-3d`, MIT), whose `starbreaker-dna` reads the `.dna`. Reading
//! the rig can go once holotable does.

use std::path::Path;

use sc_render::sc_extract::{
    AnimationClip, AnimationClips, Bone, BoneWeights, Keyframe, MeshGeometry, Skeleton,
};
use sc_render::{Assets, FaceMotion, FaceShape, FaceSkin, strongest_four};
use starbreaker_dna::DnaFile;

use crate::face::{PARTS, shares};
use crate::look::read_character;
use crate::{Error, Result};

/// The part of a `.RigLogic` file that playing a clip takes.
#[derive(Debug, PartialEq)]
pub struct FaceRig {
    /// What the controls are called; the first is always fully on.
    pub controls: Vec<String>,
    /// Their names' CRC32, which is how a clip names them.
    pub hashes: Vec<u32>,
    /// The CRC32 of each joint's bone name.
    pub joints: Vec<u32>,
    /// For each corrective shape the five controls it is the product of.
    correctives: Vec<[u8; 5]>,
}

fn bad(what: impl std::fmt::Display) -> Error {
    Error::Catalog(format!("face animation: {what}"))
}

fn bytes(file: &[u8], at: usize, len: usize) -> Result<&[u8]> {
    at.checked_add(len)
        .and_then(|end| file.get(at..end))
        .ok_or_else(|| bad("the rig's file is cut short"))
}

fn words(file: &[u8], at: usize, n: usize) -> Result<Vec<u32>> {
    let (words, _) = bytes(file, at, n * 4)?.as_chunks();
    Ok(words.iter().map(|w| u32::from_le_bytes(*w)).collect())
}

impl FaceRig {
    pub fn read(assets: &Assets, path: &str) -> Result<Self> {
        Self::parse(&assets.source().read_data(path)?)
    }

    fn parse(file: &[u8]) -> Result<Self> {
        if bytes(file, 0, 8)? != b"RIG V1.9" {
            return Err(bad("not a rig of version 1.9"));
        }
        // How many controls, correctives and joints; the sections' offsets,
        // of which the upper halves are zero.
        let counts = bytes(file, 0x40, 6)?;
        let count = |i: usize| usize::from(u16::from_le_bytes([counts[i * 2], counts[i * 2 + 1]]));
        let offsets = words(file, 0x68, 16)?;
        let section = |i: usize| offsets[i * 2] as usize;

        let names = section(0);
        let names = bytes(file, names, section(2).saturating_sub(names))?;
        let controls: Vec<String> = names
            .split(|b| *b == 0)
            .filter(|n| !n.is_empty())
            .map(|n| String::from_utf8_lossy(n).into_owned())
            .collect();
        let (correctives, _) = bytes(file, section(2), count(1) * 5)?.as_chunks();
        let rig = Self {
            hashes: words(file, section(1), count(0))?,
            joints: words(file, section(5), count(2))?,
            controls,
            correctives: correctives.to_vec(),
        };
        let known = |i: &u8| usize::from(*i) < rig.hashes.len();
        if rig.controls.len() != rig.hashes.len() || !rig.correctives.iter().flatten().all(known) {
            return Err(bad("the rig's controls do not add up"));
        }
        Ok(rig)
    }

    /// How far every shape is on, the controls' own first, then the correctives.
    fn shapes(&self, clip: &[Option<&[Keyframe<[f32; 3]>]>], frame: f32) -> Vec<f32> {
        let mut on: Vec<f32> = clip
            .iter()
            .map(|keys| keys.map_or(0.0, |keys| value_at(keys, frame)))
            .collect();
        if let Some(first) = on.first_mut() {
            *first = 1.0;
        }
        for row in &self.correctives {
            on.push(row.iter().map(|i| on[usize::from(*i)]).product());
        }
        on
    }
}

/// A control's value between its keys; before the first and after the last, theirs.
fn value_at(keys: &[Keyframe<[f32; 3]>], frame: f32) -> f32 {
    let next = keys.partition_point(|k| f32::from(k.frame) <= frame);
    let (Some(a), b) = (keys.get(next.max(1) - 1), keys.get(next)) else {
        return 0.0;
    };
    match b {
        Some(b) if next > 0 => {
            let (from, to) = (f32::from(a.frame), f32::from(b.frame));
            a.value[0] + (b.value[0] - a.value[0]) * (frame - from) / (to - from)
        }
        _ => a.value[0],
    }
}

/// `(x, y, z, w)`.
type Quat = [f32; 4];
type Vec3 = [f32; 3];

fn times(a: Quat, b: Quat) -> Quat {
    let ([ax, ay, az, aw], [bx, by, bz, bw]) = (a, b);
    [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ]
}

fn back([x, y, z, w]: Quat) -> Quat {
    [-x, -y, -z, w]
}

fn turned(q: Quat, [x, y, z]: Vec3) -> Vec3 {
    let [x, y, z, _] = times(times(q, [x, y, z, 0.0]), back(q));
    [x, y, z]
}

fn plus(a: Vec3, b: Vec3) -> Vec3 {
    std::array::from_fn(|i| a[i] + b[i])
}

/// About X, then the turned Y, then the turned Z.
fn euler([x, y, z]: Vec3) -> Quat {
    let half = |angle: f32| (angle / 2.0).sin_cos();
    let ((sx, cx), (sy, cy), (sz, cz)) = (half(x), half(y), half(z));
    times(
        times([sx, 0.0, 0.0, cx], [0.0, sy, 0.0, cy]),
        [0.0, 0.0, sz, cz],
    )
}

/// What each of a head's joints and vertices does for each shape, mixed for
/// one character.
struct Head {
    /// The head's bones, the character's own joints in place of the file's.
    bones: Vec<Bone>,
    /// The bone each joint is.
    joints: Vec<Option<usize>>,
    /// Metres, and radians about X, Y and Z: for each joint and axis, every shape.
    shifts: Vec<f32>,
    turns: Vec<f32>,
    shapes: usize,
}

/// How much of each head goes into each part, as `[head][part]`: a part
/// `shares` leave out is the mesh's own.
fn mix(shares: &[(usize, usize, f32)], heads: usize) -> Vec<[f32; PARTS.len()]> {
    let mut mix = vec![[0.0; PARTS.len()]; heads];
    for &(head, part, share) in shares {
        if let Some(row) = mix.get_mut(head) {
            row[part] += share;
        }
    }
    for part in 0..PARTS.len() {
        let sum: f32 = mix.iter().map(|row| row[part]).sum();
        mix[0][part] += 1.0 - sum;
    }
    mix
}

/// How much of a head goes into what belongs to the parts by `weights`.
fn share(weights: &[f32], row: &[f32; PARTS.len()]) -> f32 {
    weights.iter().zip(row).map(|(w, r)| w * r).sum()
}

impl Head {
    fn new(
        rig: &FaceRig,
        dna: &DnaFile,
        skeleton: Skeleton,
        mix: &[[f32; PARTS.len()]],
    ) -> std::result::Result<Self, starbreaker_dna::DnaError> {
        /// A value holds the shape in its lower bits, the rest is signed.
        const SHAPE_BITS: u32 = 9;
        const FULL: f64 = ((1u32 << (31 - SHAPE_BITS)) - 1) as f64;

        let n = rig.joints.len();
        let shapes = rig.hashes.len() + rig.correctives.len();
        let parts = PARTS.len();
        let weights = dna.joint_weights(n)?;
        let places = dna.variant_neutral_joints(n)?;
        let mut head = Self {
            joints: rig
                .joints
                .iter()
                .map(|j| skeleton.bones.iter().position(|b| b.controller_id == *j))
                .collect(),
            bones: skeleton.bones,
            shifts: vec![0.0; n * 3 * shapes],
            turns: vec![0.0; n * 3 * shapes],
            shapes,
        };
        for (h, row) in mix.iter().enumerate() {
            if row.iter().all(|share| *share == 0.0) {
                continue;
            }
            let shares: Vec<f32> = weights.chunks_exact(parts).map(|w| share(w, row)).collect();
            for (j, bone) in head.joints.iter().enumerate() {
                let Some(bone) = *bone else { continue };
                for axis in 0..3 {
                    let own = places[(h * n + j) * 3 + axis] - places[j * 3 + axis];
                    head.bones[bone].local_position[axis] += shares[j] * own;
                }
            }
            let record = &dna.variant_records[h];
            for (deltas, scale, into) in [
                (
                    dna.variant_main_deltas(h)?,
                    record.primary_delta_scale,
                    &mut head.shifts,
                ),
                (
                    dna.variant_secondary_deltas(h)?,
                    record.secondary_delta_scale,
                    &mut head.turns,
                ),
            ] {
                for delta in deltas {
                    let delta = delta?;
                    let axis = usize::from(delta.output_idx);
                    let Some(share) = shares.get(axis / 3) else {
                        continue;
                    };
                    for value in delta.packed_bytes.as_chunks().0 {
                        let value = i32::from_le_bytes(*value);
                        let shape = (value & ((1 << SHAPE_BITS) - 1)) as usize;
                        let by = f64::from(value >> SHAPE_BITS) * scale / FULL;
                        if shape < shapes {
                            into[axis * shapes + shape] += share * by as f32;
                        }
                    }
                }
            }
        }
        Ok(head)
    }

    /// Where the bones are with the shapes `on`, model space.
    fn pose(&self, on: &[f32]) -> Vec<(Vec3, Quat)> {
        let mut local: Vec<(Vec3, Quat)> = self
            .bones
            .iter()
            .map(|b| (b.local_position, b.local_rotation))
            .collect();
        let sum = |table: &[f32], joint: usize| -> Vec3 {
            std::array::from_fn(|axis| {
                let row = &table[(joint * 3 + axis) * self.shapes..][..self.shapes];
                row.iter().zip(on).map(|(by, on)| by * on).sum()
            })
        };
        for (j, bone) in self.joints.iter().enumerate() {
            let Some(bone) = *bone else { continue };
            let (position, rotation) = local[bone];
            local[bone] = (
                plus(position, sum(&self.shifts, j)),
                times(rotation, euler(sum(&self.turns, j))),
            );
        }
        // Parents come first.
        for i in 0..local.len() {
            if let Some((at, by)) = self.bones[i].parent.map(|p| local[p]) {
                let (position, rotation) = local[i];
                local[i] = (plus(at, turned(by, position)), times(by, rotation));
            }
        }
        local
    }
}

/// Metres; a vertex a shape moves less keeps its place.
const STILL: f32 = 2e-5;

/// What the shapes `used` do to the vertices of the mesh with this `dna`.
fn vertex_shapes(
    dna: &DnaFile,
    vertices: usize,
    mix: &[[f32; PARTS.len()]],
    used: &[usize],
) -> std::result::Result<Vec<FaceShape>, starbreaker_dna::DnaError> {
    let morphs = dna.expression_morphs()?;
    let weights = dna.region_weights_with_num_vertices(vertices)?;
    let shares: Vec<(usize, Vec<f32>)> = mix
        .iter()
        .enumerate()
        .filter(|(_, row)| row.iter().any(|share| *share != 0.0))
        .map(|(head, row)| {
            let (weights, _) = weights.as_chunks::<{ PARTS.len() }>();
            (head, weights.iter().map(|w| share(w, row)).collect())
        })
        .collect();
    let mut moved = vec![[0.0f32; 3]; vertices];
    let shapes = used.iter().map(|&shape| {
        moved.fill([0.0; 3]);
        for (head, shares) in &shares {
            let record = morphs.record(*head, shape);
            for (v, by) in record.iter().flat_map(|r| r.entries()) {
                if let Some(to) = moved.get_mut(v as usize) {
                    *to = plus(*to, by.map(|d| d * shares[v as usize]));
                }
            }
        }
        let far = |by: &[f32; 3]| by.iter().any(|d| d.abs() > STILL);
        let of = moved.iter().enumerate().filter(|(_, by)| far(by));
        let (vertices, offsets): (Vec<u32>, Vec<[f32; 3]>) =
            of.map(|(v, by)| (v as u32, *by)).unzip();
        FaceShape {
            vertices,
            offsets: offsets.into_iter().flatten().collect(),
        }
    });
    Ok(shapes.collect())
}

/// The face clip `path` on the head `geometry` (its `.skin`): the head of the
/// saved character `file`, or without one the head as it is.
pub fn face_motion(
    assets: &Assets,
    geometry: &str,
    path: &str,
    file: Option<&Path>,
) -> Result<FaceMotion> {
    let shares = match file {
        Some(file) => shares(&read_character(file)?["dna"]),
        None => Vec::new(),
    };
    play(assets, geometry, path, &shares)
}

fn play(
    assets: &Assets,
    geometry: &str,
    path: &str,
    shares: &[(usize, usize, f32)],
) -> Result<FaceMotion> {
    let stem = geometry
        .strip_suffix(".skin")
        .ok_or_else(|| bad(format!("{geometry} is no skin")))?;
    // `.../<head>/<head>_head.skin`
    let name = geometry.rsplit('/').nth(1).unwrap_or_default();
    let rig = FaceRig::read(
        assets,
        &format!("Objects/Characters/RigLogic/{name}.RigLogic"),
    )?;
    let file = assets.source().read_data(&format!("{stem}.dna"))?;
    let of_dna = |e: starbreaker_dna::DnaError| bad(format!("{stem}.dna: {e}"));
    let dna = DnaFile::read(&file).map_err(of_dna)?;
    let skeleton = Skeleton::read(assets.source(), geometry)?;
    let model = assets.model(geometry).map_err(bad)?;
    let vertices = model.info.vertex_count as usize;
    let clips = AnimationClips::read(assets.source(), path)?;
    let clip = clips.clips.first().ok_or_else(|| bad("an empty clip"))?;
    let curves = curves(&rig, clip);
    if curves.iter().all(Option::is_none) {
        return Err(bad(format!("{path} has no curve for {name}")));
    }

    let mix = mix(shares, usize::from(dna.header.num_variants));
    let head = Head::new(&rig, &dna, skeleton, &mix).map_err(of_dna)?;
    let last = clip.last_frame();
    let on: Vec<Vec<f32>> = (0..=last)
        .map(|f| rig.shapes(&curves, f32::from(f)))
        .collect();
    // The first control is on at rest too, and does nothing.
    let used: Vec<usize> = (1..head.shapes)
        .filter(|shape| on.iter().any(|on| on[*shape].abs() > 1e-4))
        .collect();
    let shapes = vertex_shapes(&dna, vertices, &mix, &used).map_err(of_dna)?;

    let still = head.pose(&vec![0.0; head.shapes]);
    let frames: Vec<Vec<(Vec3, Quat)>> = on
        .iter()
        .map(|on| {
            let moved = head.pose(on).into_iter().zip(&still);
            moved
                .map(|((to, by), (from, was))| (plus(to, from.map(|v| -v)), times(by, back(*was))))
                .collect()
        })
        .collect();
    // More than rounding does.
    let moves = |bone: &usize| {
        frames.iter().any(|f| {
            let (by, [x, y, z, _]) = f[*bone];
            by.iter().chain(&[x, y, z]).any(|v| v.abs() > 1e-5)
        })
    };
    let bones: Vec<usize> = (0..head.bones.len()).filter(moves).collect();
    let mesh = MeshGeometry::read(assets.source(), geometry).map_err(bad)?;
    let skin = face_skin(&mesh.bone_weights, &bones);
    Ok(FaceMotion {
        geometry: geometry.to_ascii_lowercase(),
        fps: u32::from(clip.fps.max(1)),
        frames: u32::from(last) + 1,
        bones: bones.iter().map(|b| head.bones[*b].name.clone()).collect(),
        places: bones.iter().map(|b| still[*b].0).collect(),
        moves: frames
            .iter()
            .flat_map(|f| bones.iter().map(|b| f[*b]))
            .flat_map(|([x, y, z], [i, j, k, w])| [x, y, z, i, j, k, w])
            .collect(),
        skin,
        shapes,
        weights: on
            .iter()
            .flat_map(|on| used.iter().map(|shape| on[*shape]))
            .collect(),
    })
}

/// Which of the bones that move, `bones` as indices into the skin's own list,
/// each vertex follows.
fn face_skin(vertices: &[BoneWeights], bones: &[usize]) -> FaceSkin {
    let on = |joints: &[u16], weights: &[u8], bone: u16| -> f32 {
        let of = joints.iter().zip(weights).filter(|(j, _)| **j == bone);
        of.map(|(_, w)| f32::from(*w) / 255.0).sum()
    };
    let mut skin = FaceSkin::default();
    for (v, all) in vertices.iter().enumerate() {
        let (joints, weights) = strongest_four(all);
        let mut own = all.joints;
        own.sort_unstable();
        for (i, bone) in own.iter().enumerate() {
            let whole = on(&all.joints, &all.weights, *bone);
            let moves = bones.binary_search(&usize::from(*bone));
            let (Ok(at), true) = (moves, whole > 0.0 && !own[..i].contains(bone)) else {
                continue;
            };
            skin.vertices.push(v as u32);
            skin.bones.push(at as u32);
            skin.whole.push(whole);
            skin.kept.push(on(&joints, &weights, *bone));
        }
    }
    skin
}

/// The clip's keys for each of the rig's controls.
fn curves<'a>(rig: &FaceRig, clip: &'a AnimationClip) -> Vec<Option<&'a [Keyframe<[f32; 3]>]>> {
    let of = |hash: &u32| {
        let channel = clip.channels.iter().find(|c| c.bone_hash == *hash)?;
        Some(channel.positions.as_slice()).filter(|keys| !keys.is_empty())
    };
    rig.hashes.iter().map(of).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(frame: u16, x: f32) -> Keyframe<[f32; 3]> {
        Keyframe {
            frame,
            value: [x, 0.0, 0.0],
        }
    }

    #[test]
    fn a_vertex_with_more_than_four_bones_keeps_the_strongest() {
        let few = BoneWeights {
            joints: [1, 2, 3, 0, 0, 0, 0, 0],
            weights: [102, 102, 51, 0, 0, 0, 0, 0],
        };
        let many = BoneWeights {
            joints: [1, 2, 3, 4, 5, 0, 0, 0],
            weights: [51, 51, 51, 51, 51, 0, 0, 0],
        };
        // Bones 0 and 2 do not move.
        let skin = face_skin(&[few, many], &[1, 3, 4, 5]);
        assert_eq!(skin.vertices, [0, 0, 1, 1, 1, 1]);
        assert_eq!(skin.bones, [0, 1, 0, 1, 2, 3]);
        assert_eq!(skin.whole, [0.4, 0.2, 0.2, 0.2, 0.2, 0.2]);
        assert_eq!(skin.kept[..2], [0.4, 0.2]);
        assert_eq!(skin.kept[5], 0.0);
        assert!((skin.kept[2..5].iter().sum::<f32>() - 0.75).abs() < 0.01);
    }

    /// A rig of the controls `on`, `a` and `b`, one joint, and `a` times `b`.
    fn rig_file() -> Vec<u8> {
        let mut file = vec![0; 0xa8];
        file[..8].copy_from_slice(b"RIG V1.9");
        for (at, count) in [(0x40, 3u16), (0x42, 1), (0x44, 1)] {
            file[at..at + 2].copy_from_slice(&count.to_le_bytes());
        }
        let mut section = |slot: usize, bytes: &[u8]| {
            let at = file.len() as u64;
            file[0x68 + slot * 8..][..8].copy_from_slice(&at.to_le_bytes());
            file.extend_from_slice(bytes);
        };
        section(0, b"on\0a\0b\0");
        section(2, &[1, 2, 0, 0, 0]);
        section(1, &[1, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0]);
        section(5, &[9, 0, 0, 0]);
        file
    }

    #[test]
    fn a_rig_is_read() {
        let rig = FaceRig::parse(&rig_file()).unwrap();
        assert_eq!(rig.controls, ["on", "a", "b"]);
        assert_eq!(rig.hashes, [1, 2, 3]);
        assert_eq!(rig.joints, [9]);
        assert_eq!(rig.correctives, [[1, 2, 0, 0, 0]]);
    }

    #[test]
    fn a_broken_rig_is_an_error() {
        let file = rig_file();
        assert!(FaceRig::parse(&file[..file.len() - 1]).is_err());
        assert!(FaceRig::parse(b"RIG V2.0").is_err());
    }

    #[test]
    fn a_corrective_is_the_product_of_its_controls() {
        let rig = FaceRig::parse(&rig_file()).unwrap();
        let (a, b) = ([key(0, 0.5)], [key(0, 0.0), key(4, 1.0)]);
        let on = rig.shapes(&[None, Some(&a), Some(&b)], 2.0);
        assert_eq!(on, [1.0, 0.5, 0.5, 0.25]);
    }

    #[test]
    fn a_control_goes_from_key_to_key() {
        let keys = [key(2, 1.0), key(4, 3.0)];
        let at = |frame| value_at(&keys, frame);
        assert_eq!(
            [at(0.0), at(2.0), at(3.0), at(4.0), at(9.0)],
            [1.0, 1.0, 2.0, 3.0, 3.0]
        );
        assert_eq!(value_at(&[], 1.0), 0.0);
    }

    #[test]
    fn a_part_without_shares_is_the_first_heads() {
        let mix = mix(&[(2, 0, 0.75), (1, 0, 0.25), (1, 3, 0.4)], 3);
        assert_eq!([mix[0][0], mix[1][0], mix[2][0]], [0.0, 0.25, 0.75]);
        assert_eq!([mix[0][3], mix[1][3]], [0.6, 0.4]);
        assert_eq!(mix[0][1], 1.0);
    }

    #[test]
    fn euler_turns_about_x_first() {
        let quarter = std::f32::consts::FRAC_PI_2;
        // The turned Z of a quarter about X is -Y: X goes to -Z's side.
        let [x, y, z] = turned(euler([quarter, 0.0, quarter]), [1.0, 0.0, 0.0]);
        assert!(x.abs() < 1e-6 && y.abs() < 1e-6 && (z - 1.0).abs() < 1e-6);
    }
}
