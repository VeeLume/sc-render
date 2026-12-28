//! How the skeleton's bones stand in the game's animations, for the examples that fit something to them.

use std::collections::{BTreeMap, HashSet};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use lab_catalog::Body;
use sc_extract::{AnimationClips, Pose, Skeleton};

pub const BODIES: [(Body, &str); 2] = [
    (Body::Female, "female_v2/export/bhf_skeleton_v2"),
    (Body::Male, "male_v7/export/bhm_skeleton_v7"),
];

pub type M3 = [[f64; 3]; 3];
pub type Error = Box<dyn std::error::Error>;

/// Read of a clip.
const FRAMES: u16 = 4;

pub fn mul(a: &M3, b: &M3) -> M3 {
    std::array::from_fn(|i| std::array::from_fn(|j| (0..3).map(|k| a[i][k] * b[k][j]).sum()))
}

pub fn transposed(a: &M3) -> M3 {
    std::array::from_fn(|i| std::array::from_fn(|j| a[j][i]))
}

pub fn matrix(q: [f32; 4]) -> M3 {
    let [x, y, z, w] = q.map(f64::from);
    [
        [
            1.0 - 2.0 * (y * y + z * z),
            2.0 * (x * y - z * w),
            2.0 * (x * z + y * w),
        ],
        [
            2.0 * (x * y + z * w),
            1.0 - 2.0 * (x * x + z * z),
            2.0 * (y * z - x * w),
        ],
        [
            2.0 * (x * z - y * w),
            2.0 * (y * z + x * w),
            1.0 - 2.0 * (x * x + y * y),
        ],
    ]
}

/// Axis times angle.
pub fn turn(m: &M3) -> [f64; 3] {
    let angle = ((m[0][0] + m[1][1] + m[2][2] - 1.0) / 2.0)
        .clamp(-1.0, 1.0)
        .acos();
    let k = if angle < 1e-6 {
        0.5
    } else {
        angle / (2.0 * angle.sin().max(1e-6))
    };
    [
        k * (m[2][1] - m[1][2]),
        k * (m[0][2] - m[2][0]),
        k * (m[1][0] - m[0][1]),
    ]
}

/// One frame: every bone's place and turn from the bind pose, and whether the clip has it.
pub struct Frame(pub Vec<(M3, [f64; 3], bool)>);

pub struct Rig {
    pub skeleton: Skeleton,
    pub names: Vec<String>,
    pub bind: Vec<M3>,
}

impl Rig {
    /// The skeleton at one of `BODIES`' paths.
    pub fn read(assets: &sc_render::Assets, path: &str) -> Result<Self, Error> {
        let chr = format!("Data/Objects/Characters/Human/{path}.chr");
        let skeleton = Skeleton::read(assets.source(), &chr)?;
        let bones = skeleton.bones.iter();
        Ok(Self {
            names: bones.clone().map(|b| b.name.to_ascii_lowercase()).collect(),
            bind: bones.map(|b| matrix(b.rotation)).collect(),
            skeleton,
        })
    }

    pub fn at(&self, name: &str) -> usize {
        let found = self.names.iter().position(|n| n == name);
        found.unwrap_or_else(|| panic!("no bone {name}"))
    }

    /// How a bone is turned under its parent from the bind pose, along the model's axes.
    pub fn turned(&self, f: &Frame, bone: usize) -> M3 {
        let parent = self.skeleton.bones[bone].parent.expect("a parent");
        mul(&transposed(&f.0[parent].0), &f.0[bone].0)
    }

    /// How far a bone is from its place under its parent, in metres along the model's axes.
    pub fn moved(&self, f: &Frame, bone: usize) -> [f64; 3] {
        let bones = &self.skeleton.bones;
        let parent = bones[bone].parent.expect("a parent");
        let away: [f64; 3] = std::array::from_fn(|i| f.0[bone].1[i] - f.0[parent].1[i]);
        let back = transposed(&f.0[parent].0);
        std::array::from_fn(|i| {
            let now: f64 = (0..3).map(|k| back[i][k] * away[k]).sum();
            now - f64::from(bones[bone].position[i] - bones[parent].position[i])
        })
    }
}

pub fn frames(assets: &sc_render::Assets, body: Body, rig: &Rig, nth: usize) -> Vec<Frame> {
    let mut files: BTreeMap<String, HashSet<String>> = BTreeMap::new();
    for clip in lab_catalog::motions(assets, body).iter().step_by(nth) {
        let (file, name) = clip.split_once('#').unwrap_or((clip, ""));
        files
            .entry(file.to_string())
            .or_default()
            .insert(name.to_string());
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
                    let Ok(read) = AnimationClips::read(assets.source(), file) else {
                        continue;
                    };
                    let mut found = Vec::new();
                    for clip in &read.clips {
                        let name = clip.name.replace('\\', "/").to_ascii_lowercase();
                        let name = name.strip_prefix("data/").unwrap_or(&name);
                        if clip.additive || !(names.contains("") || names.contains(name)) {
                            continue;
                        }
                        let has: HashSet<u32> = clip.channels.iter().map(|c| c.bone_hash).collect();
                        for k in 0..FRAMES {
                            let at = f32::from(clip.last_frame()) * (f32::from(k) + 0.5)
                                / f32::from(FRAMES);
                            let mut pose = Pose::new(&rig.skeleton);
                            pose.apply(clip, at, 1.0);
                            let bones = rig.skeleton.bones.iter().zip(&rig.bind);
                            let bones = bones.zip(pose.model_space()).map(|((b, bind), at)| {
                                let turned = mul(&matrix(at.rotation), &transposed(bind));
                                (
                                    turned,
                                    at.position.map(f64::from),
                                    has.contains(&b.controller_id),
                                )
                            });
                            found.push(Frame(bones.collect()));
                            if clip.last_frame() < 2 {
                                break;
                            }
                        }
                    }
                    all.lock().expect("frames lock").insert(i, found);
                }
            });
        }
    });
    // In the files' order, so that the same game gives the same table.
    all.into_inner()
        .expect("frames lock")
        .into_values()
        .flatten()
        .collect()
}

pub fn other(name: &str) -> String {
    if let Some(rest) = name.strip_prefix("left") {
        format!("right{rest}")
    } else if let Some(rest) = name.strip_prefix("right") {
        format!("left{rest}")
    } else {
        name.to_string()
    }
}
