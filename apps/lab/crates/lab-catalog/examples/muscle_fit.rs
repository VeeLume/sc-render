//! Fit how the skeleton's bones between the joints (muscles, `LeftGlut_def`, and
//! what twists a limb, `LeftArm_Start_sIk1`) go along with the joints: writes `packages/sc-render/src/muscle-fit.ts`. No file of the game
//! says it, its clips only have the result. Of every nth clip a few frames are
//! read; what a table is off by between two of them goes to stderr.
//!
//! ```bash
//! cargo run -p lab-catalog --example muscle_fit -- packages/sc-render/src/muscle-fit.ts [nth]
//! ```

use std::collections::{BTreeMap, HashSet};
use std::fmt::Write;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use lab_catalog::Body;
use sc_extract::{AnimationClips, Pose, Skeleton};

/// The left and the middle ones, and the joints that move each. The right side
/// is the left one's mirror image.
const MUSCLES: [(&str, &[&str]); 20] = [
    ("leftsartorius_def", &["leftupleg"]),
    ("leftpsoas_def", &["leftupleg"]),
    ("crotch_def", &["leftupleg", "rightupleg"]),
    ("leftglut_def", &["leftupleg"]),
    ("leftthighceps_def", &["leftleg"]),
    ("leftcalf_def", &["leftleg"]),
    ("leftachillies_def", &["leftfoot"]),
    ("leftanklefront_def", &["leftfoot"]),
    ("leftlat_def", &["leftshoulder", "leftarm"]),
    ("leftpec_def", &["leftshoulder", "leftarm"]),
    ("lefttrapezius_def", &["leftshoulder", "neck"]),
    ("leftsternocostal_def", &["leftarm"]),
    ("leftdelt_def", &["leftarm"]),
    ("leftarmbicep_def", &["leftarm", "leftforearm"]),
    ("leftarmelbowpit_def", &["leftarm", "leftforearm"]),
    ("leftsterno_def", &["neck", "leftshoulder"]),
    ("leftupleg_start_sik1", &["leftupleg"]),
    ("leftfoot_start_sik1", &["leftfoot"]),
    ("leftarm_start_sik1", &["leftarm"]),
    ("lefthand_start_sik1", &["lefthand"]),
];
/// Those that turn about a limb, from one bone to the other, about as far as
/// their joint does, or as far back; the fit is what that leaves. The hip's does
/// too, but the fit alone comes nearer.
const TWISTS: [(&str, [&str; 2], f64); 3] = [
    ("leftfoot_start_sik1", ["leftleg", "leftfoot"], 1.0),
    ("leftarm_start_sik1", ["leftarm", "leftforearm"], -1.0),
    ("lefthand_start_sik1", ["leftforearm", "lefthand"], 1.0),
];
const FRAMES: u16 = 4;
/// Holds back what the clips hardly show, a knee bent sideways.
const RIDGE: f64 = 2e-3;
/// Some clips were made for another body: the worst are left out.
const KEEP: f64 = 0.85;

type M3 = [[f64; 3]; 3];
type Error = Box<dyn std::error::Error>;

fn mul(a: &M3, b: &M3) -> M3 {
    std::array::from_fn(|i| std::array::from_fn(|j| (0..3).map(|k| a[i][k] * b[k][j]).sum()))
}

fn transposed(a: &M3) -> M3 {
    std::array::from_fn(|i| std::array::from_fn(|j| a[j][i]))
}

fn matrix(q: [f32; 4]) -> M3 {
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
fn turn(m: &M3) -> [f64; 3] {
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

/// How far a rotation turns about an axis.
fn twist(m: &M3, axis: [f64; 3]) -> f64 {
    let sines = [m[2][1] - m[1][2], m[0][2] - m[2][0], m[1][0] - m[0][1]];
    let sine: f64 = (0..3).map(|i| sines[i] * axis[i]).sum();
    2.0 * sine.atan2(1.0 + m[0][0] + m[1][1] + m[2][2])
}

/// One frame: every bone's place and turn from the bind pose, and whether the clip has it.
struct Frame(Vec<(M3, [f64; 3], bool)>);

struct Rig {
    skeleton: Skeleton,
    names: Vec<String>,
    bind: Vec<M3>,
}

impl Rig {
    fn at(&self, name: &str) -> usize {
        let found = self.names.iter().position(|n| n == name);
        found.unwrap_or_else(|| panic!("no bone {name}"))
    }

    /// How a bone is turned under its parent from the bind pose, along the model's axes.
    fn turned(&self, f: &Frame, bone: usize) -> M3 {
        let parent = self.skeleton.bones[bone].parent.expect("a parent");
        mul(&transposed(&f.0[parent].0), &f.0[bone].0)
    }

    /// How far a bone is from its place under its parent, in metres along the model's axes.
    fn moved(&self, f: &Frame, bone: usize) -> [f64; 3] {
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

fn frames(assets: &sc_render::Assets, body: Body, rig: &Rig, nth: usize) -> Vec<Frame> {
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

fn other(name: &str) -> String {
    if let Some(rest) = name.strip_prefix("left") {
        format!("right{rest}")
    } else if let Some(rest) = name.strip_prefix("right") {
        format!("left{rest}")
    } else {
        name.to_string()
    }
}

/// `a x = b` for a symmetric positive `a`, by elimination.
fn solve(mut a: Vec<Vec<f64>>, mut b: Vec<[f64; 6]>) -> Vec<[f64; 6]> {
    let n = a.len();
    for i in 0..n {
        for j in i + 1..n {
            let k = a[j][i] / a[i][i];
            let (above, below) = a.split_at_mut(j);
            for (x, y) in below[0].iter_mut().zip(&above[i]) {
                *x -= k * y;
            }
            b[j] = std::array::from_fn(|c| b[j][c] - k * b[i][c]);
        }
    }
    for i in (0..n).rev() {
        b[i] = std::array::from_fn(|c| {
            let rest: f64 = (i + 1..n).map(|j| a[i][j] * b[j][c]).sum();
            (b[i][c] - rest) / a[i][i]
        });
    }
    b
}

/// What moves a muscle, and where that puts it: metres, then axis times angle.
type Sample = (Vec<f64>, [f64; 6]);

fn guess(table: &[[f64; 6]], by: &[f64]) -> [f64; 6] {
    std::array::from_fn(|c| by.iter().zip(table).map(|(x, row)| x * row[c]).sum())
}

/// How far the three numbers from `at` on are off.
fn off(table: &[[f64; 6]], (by, to): &Sample, at: usize) -> f64 {
    let is = guess(table, by);
    (at..at + 3)
        .map(|c| (is[c] - to[c]).powi(2))
        .sum::<f64>()
        .sqrt()
}

/// Least squares for the three numbers from `at` on, over the samples that fit best.
fn fit(samples: &[Sample], at: usize) -> Vec<[f64; 6]> {
    let n = samples[0].0.len();
    let mut table = Vec::new();
    let mut limit = f64::INFINITY;
    for _ in 0..5 {
        let mut a = vec![vec![0.0; n]; n];
        let mut b = vec![[0.0; 6]; n];
        let mut count = 0.0;
        for s in samples {
            if limit.is_finite() && off(&table, s, at) > limit {
                continue;
            }
            count += 1.0;
            for i in 0..n {
                for j in 0..n {
                    a[i][j] += s.0[i] * s.0[j];
                }
                for c in 0..6 {
                    b[i][c] += s.0[i] * s.1[c];
                }
            }
        }
        for (i, row) in a.iter_mut().enumerate() {
            row[i] += RIDGE * count;
        }
        table = solve(a, b);
        let mut errors: Vec<f64> = samples.iter().map(|s| off(&table, s, at)).collect();
        errors.sort_by(f64::total_cmp);
        limit = errors[((errors.len() - 1) as f64 * KEEP) as usize];
    }
    table
}

fn samples(
    rig: &Rig,
    frames: &[Frame],
    muscle: &str,
    joints: &[&str],
    mirror: bool,
) -> Vec<Sample> {
    let name = |n: &str| if mirror { other(n) } else { n.to_string() };
    let bone = rig.at(&name(muscle));
    let joints: Vec<usize> = joints.iter().map(|j| rig.at(&name(j))).collect();
    // Seen in a mirror across the body.
    let sign = |i: usize| if mirror && i == 0 { -1.0 } else { 1.0 };
    let twists = TWISTS
        .iter()
        .find(|t| t.0 == muscle)
        .map(|(_, along, share)| {
            let [from, to] = along.map(|n| rig.skeleton.bones[rig.at(&name(n))].position);
            let way: [f64; 3] = std::array::from_fn(|i| f64::from(to[i] - from[i]));
            let length = way.iter().map(|x| x * x).sum::<f64>().sqrt();
            (way.map(|x| x / length), *share)
        });
    let has = |f: &&Frame| f.0[bone].2 && joints.iter().all(|j| f.0[*j].2);
    frames
        .iter()
        .filter(has)
        .map(|f| {
            let mut by = Vec::new();
            for joint in &joints {
                let m = rig.turned(f, *joint);
                for (i, row) in m.iter().enumerate() {
                    for (j, x) in row.iter().enumerate() {
                        by.push(sign(i) * sign(j) * x - f64::from(u8::from(i == j)));
                    }
                }
            }
            let (moved, mut turned) = (rig.moved(f, bone), turn(&rig.turned(f, bone)));
            if let Some((axis, share)) = twists {
                let angle: f64 = (0..3).map(|i| turned[i] * axis[i]).sum();
                let left = angle - share * twist(&rig.turned(f, joints[0]), axis);
                let round = std::f64::consts::TAU;
                let left = left - round * (left / round).round();
                turned = axis.map(|x| x * left);
            }
            let flip = if mirror { -1.0 } else { 1.0 };
            let to = std::array::from_fn(|c| match c {
                0..3 => sign(c) * moved[c],
                _ => flip * sign(c - 3) * turned[c - 3],
            });
            (by, to)
        })
        .collect()
}

fn main() -> Result<(), Error> {
    let mut args = std::env::args().skip(1);
    let file = args.next().ok_or("where to write the table")?;
    let nth: usize = args.next().map_or(Ok(12), |n| n.parse())?;
    let assets = sc_render::Assets::open()?;
    let mut out = String::from(
        "// Generated from the game's animations by lab-catalog's example `muscle_fit`.\n\n\
         /** `by`: the joints; `move` (mm) and `turn` (mrad, axis times angle): three numbers for each of a joint's nine. `twist`: turns first about the limb between two bones, by this share of what the joint does. */\n\
         export interface MuscleFit {\n\tby: string[];\n\ttwist?: { along: [string, string]; share: number };\n\tmove?: number[];\n\tturn: number[];\n}\n\n\
         /** By the skeleton's file, then by the bone; the right side mirrors the left. */\n\
         export const MUSCLES: Record<string, Record<string, MuscleFit>> = {\n",
    );
    let bodies = [
        (Body::Female, "female_v2/export/bhf_skeleton_v2"),
        (Body::Male, "male_v7/export/bhm_skeleton_v7"),
    ];
    for (body, path) in bodies {
        let chr = format!("Data/Objects/Characters/Human/{path}.chr");
        let skeleton = Skeleton::read(assets.source(), &chr)?;
        let bones = skeleton.bones.iter();
        let rig = Rig {
            names: bones.clone().map(|b| b.name.to_ascii_lowercase()).collect(),
            bind: bones.map(|b| matrix(b.rotation)).collect(),
            skeleton,
        };
        let frames = frames(&assets, body, &rig, nth);
        eprintln!("{path}: {} frames; off by, median and 90 %:", frames.len());
        let stem = path.rsplit('/').next().unwrap_or(path);
        writeln!(out, "\t{stem}: {{")?;
        for (muscle, joints) in MUSCLES {
            let mut all = samples(&rig, &frames, muscle, joints, false);
            all.extend(samples(&rig, &frames, muscle, joints, true));
            let tables = [fit(&all, 0), fit(&all, 3)];
            let mut errors = [0, 3].map(|at| {
                let mut e: Vec<f64> = all.iter().map(|s| off(&tables[at / 3], s, at)).collect();
                e.sort_by(f64::total_cmp);
                e
            });
            let [cm, degrees] = &mut errors;
            let part = |e: &[f64], p: f64| e[((e.len() - 1) as f64 * p) as usize];
            eprintln!(
                "  {muscle:22} {:5.2} {:5.2} cm  {:5.1} {:5.1} degrees",
                part(cm, 0.5) * 100.0,
                part(cm, 0.9) * 100.0,
                part(degrees, 0.5).to_degrees(),
                part(degrees, 0.9).to_degrees()
            );
            let numbers = |table: &[[f64; 6]], at: usize| {
                let rows = table.iter().flat_map(|row| row[at..at + 3].to_vec());
                let rounded = rows.map(|x| format!("{}", (x * 1000.0).round() as i64));
                rounded.collect::<Vec<_>>().join(", ")
            };
            let by = joints.iter().map(|j| format!("'{j}'"));
            let by = by.collect::<Vec<_>>().join(", ");
            writeln!(out, "\t\t{muscle}: {{\n\t\t\tby: [{by}],")?;
            if let Some((_, [from, to], share)) = TWISTS.iter().find(|t| t.0 == muscle) {
                let along = format!("['{from}', '{to}']");
                writeln!(out, "\t\t\ttwist: {{ along: {along}, share: {share} }},")?;
            }
            let moves = numbers(&tables[0], 0);
            if moves.split(", ").any(|x| x != "0") {
                writeln!(out, "\t\t\tmove: [{moves}],")?;
            }
            writeln!(out, "\t\t\tturn: [{}]\n\t\t}},", numbers(&tables[1], 3))?;
        }
        writeln!(out, "\t}},")?;
    }
    out.push_str("};\n");
    // No comma after the last of each.
    let out = out
        .replace("},\n\t},", "}\n\t},")
        .replace("\t},\n};", "\t}\n};");
    std::fs::write(&file, out)?;
    Ok(())
}
