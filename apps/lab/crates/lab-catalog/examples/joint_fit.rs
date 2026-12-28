//! What the game's animations do with each joint: writes `apps/lab/src/lib/checks/joint-fit.ts`,
//! by which a pose made by hand is told where it goes further than any of them.
//!
//! ```bash
//! cargo run -p lab-catalog --example joint_fit -- apps/lab/src/lib/checks/joint-fit.ts [nth]
//! ```

use std::fmt::Write;

use clip_frames::{BODIES, Error, M3, Rig, frames, other, turn};

#[allow(dead_code)]
mod clip_frames;

/// The left and the middle ones; the right side is the left one's mirror image.
const JOINTS: [&str; 13] = [
    "spine",
    "spine1",
    "spine2",
    "spine3",
    "neck",
    "head",
    "leftshoulder",
    "leftarm",
    "leftforearm",
    "lefthand",
    "leftupleg",
    "leftleg",
    "leftfoot",
];
/// Degrees around a rotation that count as seen with it.
const NEAR: f64 = 12.0;
/// A rotation of fewer frames than this share is a clip that went wrong, or was made for another body.
const RARE: f64 = 3e-4;

type Quaternion = [f64; 4];

fn quaternion(m: &M3) -> Quaternion {
    let by = turn(m);
    let angle = by.iter().map(|x| x * x).sum::<f64>().sqrt();
    let k = if angle < 1e-9 {
        0.5
    } else {
        (angle / 2.0).sin() / angle
    };
    [by[0] * k, by[1] * k, by[2] * k, (angle / 2.0).cos()]
}

fn apart(a: &Quaternion, b: &Quaternion) -> f64 {
    let dot: f64 = (0..4).map(|i| a[i] * b[i]).sum();
    2.0 * dot.abs().min(1.0).acos().to_degrees()
}

fn main() -> Result<(), Error> {
    let mut args = std::env::args().skip(1);
    let file = args.next().ok_or("where to write the table")?;
    let nth: usize = args.next().map_or(Ok(6), |n| n.parse())?;
    let assets = sc_render::Assets::open()?;
    let mut out = format!(
        "// Generated from the game's animations by lab-catalog's example `joint_fit`.\n\n\
         /** Degrees around each rotation that the animations reach too. */\n\
         export const NEAR = {NEAR};\n\n\
         /** By the skeleton's file, then by the bone: rotations under its parent from the bind pose, along the model's axes, as the x, y and z of quaternions (thousandths, w is not negative). The right side mirrors the left. */\n\
         export const JOINTS: Record<string, Record<string, number[]>> = {{\n"
    );
    for (body, path) in BODIES {
        let rig = Rig::read(&assets, path)?;
        let frames = frames(&assets, body, &rig, nth);
        eprintln!("{path}: {} frames; rotations kept, dropped:", frames.len());
        let stem = path.rsplit('/').next().unwrap_or(path);
        writeln!(out, "\t{stem}: {{")?;
        for joint in JOINTS {
            let sides = [(joint.to_string(), 1.0), (other(joint), -1.0)];
            let mut seen: Vec<(Quaternion, usize)> = Vec::new();
            let mut count = 0;
            for (name, flip) in &sides {
                let bone = rig.at(name);
                for f in frames.iter().filter(|f| f.0[bone].2) {
                    let [x, y, z, w] = quaternion(&rig.turned(f, bone));
                    // Seen in a mirror across the body.
                    let q = [x, flip * y, flip * z, w];
                    count += 1;
                    match seen.iter_mut().find(|(s, _)| apart(s, &q) < NEAR) {
                        Some((_, n)) => *n += 1,
                        None => seen.push((q, 1)),
                    }
                }
            }
            let all = seen.len();
            let least = (f64::from(count) * RARE).max(2.0);
            seen.retain(|(_, n)| *n as f64 >= least);
            eprintln!("  {joint:14} {:4} {:4}", seen.len(), all - seen.len());
            let numbers = seen.iter().flat_map(|(q, _)| q[..3].to_vec());
            let numbers = numbers.map(|x| format!("{}", (x * 1000.0).round() as i64));
            let numbers = numbers.collect::<Vec<_>>().join(", ");
            writeln!(out, "\t\t{joint}: [{numbers}],")?;
        }
        writeln!(out, "\t}},")?;
    }
    out.push_str("};\n");
    let out = out
        .replace("],\n\t},", "]\n\t},")
        .replace("\t},\n};", "\t}\n};");
    std::fs::write(&file, out)?;
    Ok(())
}
