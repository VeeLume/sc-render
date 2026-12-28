//! Where a body is in all of its animations, to find one by how it looks.

use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use sc_render::{Assets, Motion};
use serde::{Deserialize, Serialize};

use crate::{Body, Result, motions};

/// Seconds between two moments of a clip, and how many it has at most.
const APART: f32 = 0.5;
const MOST: usize = 10;
/// Millimetres one point at least has to move for another moment.
const MOVED: i32 = 60;

/// Metres from the head's bone, where it sits on the neck, to between the eyes and the mouth.
const FACE: [f32; 3] = [0.0, 0.1, 0.05];

/// The bones whose places are kept, in this order; `face` comes after them.
const POINTS: [&str; 18] = [
    "hips",
    "spine3",
    "neck",
    "head",
    "leftarm",
    "leftforearm",
    "lefthand",
    "lefthandmiddle1",
    "leftleg",
    "leftfoot",
    "lefttoe",
    "rightarm",
    "rightforearm",
    "righthand",
    "righthandmiddle1",
    "rightleg",
    "rightfoot",
    "righttoe",
];

/// The moments of all animations of a body.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PoseIndex {
    /// As [`motions`] has them.
    pub clips: Vec<String>,
    pub points: Vec<String>,
    /// For every moment its clip, when it is, and how far the body is turned to
    /// its left, in degrees.
    pub clip: Vec<u32>,
    pub seconds: Vec<f32>,
    pub turned: Vec<i16>,
    /// For every moment x, y and z of each of `points` in millimetres: from
    /// below the hips, y to where the body faces, z up from the ground.
    pub places: Vec<i16>,
}

impl PoseIndex {
    /// The moments as bytes for the page: `clip`, `seconds`, `turned`, `places`, one after the other.
    pub fn bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.clip.len() * 10 + self.places.len() * 2);
        out.extend(self.clip.iter().flat_map(|x| x.to_le_bytes()));
        out.extend(self.seconds.iter().flat_map(|x| x.to_le_bytes()));
        out.extend(self.turned.iter().flat_map(|x| x.to_le_bytes()));
        out.extend(self.places.iter().flat_map(|x| x.to_le_bytes()));
        out
    }
}

/// The index for a body, or the one kept in `folder` for the same `archive` and code.
pub fn pose_index(assets: &Assets, archive: &Path, folder: &Path, body: Body) -> Result<PoseIndex> {
    let kind = match body {
        Body::Female => "female-poses",
        Body::Male => "male-poses",
    };
    crate::kept::kept(archive, folder, kind, || build(assets, body))
}

fn build(assets: &Assets, body: Body) -> Result<PoseIndex> {
    let skeleton = match body {
        Body::Female => "Data/Objects/Characters/Human/female_v2/export/bhf_skeleton_v2.chr",
        Body::Male => "Data/Objects/Characters/Human/male_v7/export/bhm_skeleton_v7.chr",
    };
    let reader = assets
        .motion_reader(skeleton)
        .map_err(|e| crate::Error::Catalog(e.to_string()))?;
    let bones = &reader.skeleton().bones;
    let names: Vec<String> = bones.iter().map(|b| b.name.to_ascii_lowercase()).collect();
    let at = |name: &str| {
        let found = names.iter().position(|n| n == name);
        found.ok_or_else(|| crate::Error::Catalog(format!("{skeleton} has no bone {name}")))
    };
    let points = POINTS.iter().map(|p| at(p)).collect::<Result<Vec<_>>>()?;
    let head = at("head")?;
    let wanted = Places {
        hips: [at("hips")?, at("leftupleg")?, at("rightupleg")?],
        points,
        head,
        // As the head's own bone has it.
        face: rotated(conjugate(bones[head].rotation), FACE),
    };

    // A file with all that is wanted of it: one clip, or some of a pack.
    let mut files: BTreeMap<String, HashSet<String>> = BTreeMap::new();
    for clip in motions(assets, body) {
        // Those of faces move no bones.
        if clip.ends_with("_face.caf") || clip.contains("/face/") {
            continue;
        }
        let (file, name) = clip.split_once('#').unwrap_or((&clip, ""));
        let names = files.entry(file.to_string()).or_default();
        names.insert(name.to_string());
    }
    let files: Vec<_> = files.into_iter().collect();
    let (next, all) = (AtomicUsize::new(0), Mutex::new(BTreeMap::new()));
    std::thread::scope(|s| {
        for _ in 0..6 {
            s.spawn(|| {
                loop {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    let Some((file, names)) = files.get(i) else {
                        break;
                    };
                    // One that cannot be read cannot be played either.
                    let Ok(read) = reader.moments(file, APART, MOST) else {
                        continue;
                    };
                    let mut found = Vec::new();
                    for m in read {
                        let name = m.clip.replace('\\', "/").to_ascii_lowercase();
                        let name = name.strip_prefix("data/").unwrap_or(&name);
                        let path = if names.contains("") {
                            file.clone()
                        } else if names.contains(name) {
                            format!("{file}#{name}")
                        } else {
                            continue;
                        };
                        found.push((path, moments(&m.seconds, &m.poses, &wanted)));
                    }
                    all.lock().expect("poses lock").insert(i, found);
                }
            });
        }
    });

    let mut index = PoseIndex {
        points: POINTS
            .iter()
            .chain(&["face"])
            .map(ToString::to_string)
            .collect(),
        ..PoseIndex::default()
    };
    // In the files' order, so that the same game gives the same index.
    for (path, moments) in all
        .into_inner()
        .expect("poses lock")
        .into_values()
        .flatten()
    {
        let clip = index.clips.len() as u32;
        index.clips.push(path);
        for (seconds, turned, places) in moments {
            index.clip.push(clip);
            index.seconds.push(seconds);
            index.turned.push(turned);
            index.places.extend(places);
        }
    }
    Ok(index)
}

type Moment = (f32, i16, Vec<i16>);

/// Where to look in a pose, by the bones' places in it.
struct Places {
    points: Vec<usize>,
    /// The hips' own bone and both thighs'.
    hips: [usize; 3],
    head: usize,
    /// [`FACE`] along the head's bone.
    face: [f32; 3],
}

fn conjugate([x, y, z, w]: [f32; 4]) -> [f32; 4] {
    [-x, -y, -z, w]
}

fn rotated([x, y, z, w]: [f32; 4], v: [f32; 3]) -> [f32; 3] {
    let cross = |a: [f32; 3], b: [f32; 3]| {
        [
            a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0],
        ]
    };
    let q = [x, y, z];
    let t = cross(q, v).map(|c| 2.0 * c);
    let u = cross(q, t);
    std::array::from_fn(|k| v[k] + w * t[k] + u[k])
}

/// The moments of a clip that differ from the one before.
fn moments(seconds: &[f32], poses: &Motion, body: &Places) -> Vec<Moment> {
    let mut out: Vec<Moment> = Vec::new();
    let bones = poses.bones as usize * Motion::STRIDE;
    for (seconds, pose) in seconds.iter().zip(poses.data.chunks_exact(bones)) {
        let at =
            |bone: usize| -> [f32; 3] { std::array::from_fn(|k| pose[bone * Motion::STRIDE + k]) };
        let [middle, left, right] = body.hips.map(at);
        let turned = facing(left, right);
        let (sin, cos) = (-turned).sin_cos();
        let mut places = Vec::with_capacity((body.points.len() + 1) * 3);
        let head: [f32; 4] = std::array::from_fn(|k| pose[body.head * Motion::STRIDE + 3 + k]);
        let ahead = rotated(head, body.face);
        let neck = at(body.head);
        let face = std::array::from_fn(|k| neck[k] + ahead[k]);
        for [x, y, z] in body.points.iter().map(|p| at(*p)).chain([face]) {
            let (x, y) = (x - middle[0], y - middle[1]);
            let own = [x * cos - y * sin, x * sin + y * cos, z];
            places.extend(own.map(|m| (m * 1000.0).round() as i16));
        }
        let same = out.last().is_some_and(|(_, _, before)| {
            let pairs = before.iter().zip(&places);
            pairs
                .into_iter()
                .all(|(a, b)| (i32::from(*a) - i32::from(*b)).abs() < MOVED)
        });
        if !same {
            out.push((*seconds, turned.to_degrees().round() as i16, places));
        }
    }
    out
}

/// How far a body is turned to its left from facing +Y, by where its hips are:
/// also for one that lies or bends over.
fn facing(left: [f32; 3], right: [f32; 3]) -> f32 {
    let [x, y] = [right[0] - left[0], right[1] - left[1]];
    if x.hypot(y) < 0.03 { 0.0 } else { y.atan2(x) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn places_are_as_the_body_faces() {
        // It faces -X: its right is at +Y.
        let turned = facing([0.0, -0.1, 1.0], [0.0, 0.1, 1.0]);
        assert!((turned.to_degrees() - 90.0).abs() < 1e-3);

        let bone = |x: f32, y: f32, z: f32| [x, y, z, 0.0, 0.0, 0.0, 1.0];
        let pose = [
            bone(2.0, 0.0, 1.0),
            bone(2.0, -0.1, 1.0),
            bone(2.0, 0.1, 1.0),
            // Half a metre ahead of it, and a little to its right.
            bone(1.5, 0.2, 1.5),
        ];
        let motion = Motion {
            fps: 0,
            frames: 2,
            bones: 4,
            data: [pose, pose].concat().concat(),
        };
        let body = Places {
            points: vec![3],
            hips: [0, 1, 2],
            head: 3,
            face: [0.0, 0.1, 0.0],
        };
        let found = moments(&[0.1, 0.6], &motion, &body);
        // The second moment is the first again; the head is not turned as the hips are.
        assert_eq!(found, [(0.1, 90, vec![200, 500, 1500, 300, 500, 1500])]);

        // A quarter turn about the vertical.
        let half = std::f32::consts::FRAC_1_SQRT_2;
        let [x, y, _] = rotated([0.0, 0.0, half, half], [0.0, 1.0, 0.0]);
        assert!((x + 1.0).abs() < 1e-6 && y.abs() < 1e-6);
    }
}
