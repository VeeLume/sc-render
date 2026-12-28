//! A face animation (`_face.caf`): its controls and their range, and how far
//! they move the head's bones and vertices.
//!
//! ```bash
//! cargo run -p lab-catalog --example face_probe -- [clip] [male|female] [.chf]
//! ```

use sc_render::sc_extract::AnimationClips;

const GASP: &str = "animations/characters/human/female_v2/emotes/face/emote_gasp_m_stand_bigreaction_generic_02_face.caf";

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let path = args.next().unwrap_or_else(|| GASP.to_string());
    let gender = args.next().unwrap_or_else(|| "female".to_string());
    let file = args.next().map(std::path::PathBuf::from);
    let head = format!("protos_human_{gender}_face_t1_pu");
    let assets = sc_render::Assets::open()?;

    let rig = format!("Objects/Characters/RigLogic/{head}.RigLogic");
    let rig = lab_catalog::FaceRig::read(&assets, &rig)?;
    let clips = AnimationClips::read(assets.source(), &path)?;
    let clip = clips.clips.first().ok_or("an empty clip")?;
    println!(
        "{path}\n{} channels, frames 0 to {} at {} fps, additive {}",
        clip.channels.len(),
        clip.last_frame(),
        clip.fps,
        clip.additive
    );
    let mut unknown = 0;
    for c in &clip.channels {
        let name = rig.hashes.iter().position(|h| *h == c.bone_hash);
        let Some(name) = name.map(|i| &rig.controls[i]) else {
            unknown += 1;
            println!("  {:08x} is no control of the rig", c.bone_hash);
            continue;
        };
        let keys = c.positions.len();
        let values = || c.positions.iter().map(|k| k.value[0]);
        let (low, high) = (values().reduce(f32::min), values().reduce(f32::max));
        let range = match (low, high) {
            (Some(low), Some(high)) => format!("{keys:4} keys {low:7.3} to {high:7.3}"),
            _ => "   no keys".to_string(),
        };
        println!("  {:08x} {name:40} {range}", c.bone_hash);
    }
    println!(
        "{} of {} channels are among the rig's {} controls",
        clip.channels.len() - unknown,
        clip.channels.len(),
        rig.controls.len()
    );

    let geometry = format!("Objects/Characters/Human/heads/{gender}/pu/{head}/{head}_head.skin");
    let t = std::time::Instant::now();
    let m = lab_catalog::face_motion(&assets, &geometry, &path, file.as_deref())?;
    println!(
        "\nplayed in {:.0?}: {} frames, {} bones of {} joints, {} shapes with {} vertices",
        t.elapsed(),
        m.frames,
        m.bones.len(),
        rig.joints.len(),
        m.shapes.len(),
        m.shapes.iter().map(|s| s.vertices.len()).sum::<usize>()
    );
    for (i, name) in m.bones.iter().enumerate() {
        let all = (0..m.frames as usize).map(|f| &m.moves[(f * m.bones.len() + i) * 7..][..7]);
        let turn = |m: &[f32]| m[6].abs().min(1.0).acos().to_degrees() * 2.0;
        let far = |m: &[f32]| m[..3].iter().map(|v| v * v).sum::<f32>().sqrt() * 1000.0;
        let (mm, deg) = all.fold((0.0f32, 0.0f32), |(a, b), m| {
            (a.max(far(m)), b.max(turn(m)))
        });
        println!("  {name:44} {mm:6.1} mm {deg:6.1}°");
    }
    // How far the shapes alone move the surface.
    let vertices = m.shapes.iter().flat_map(|s| s.vertices.iter().max()).max();
    let mut worst = (0.0f32, 0, 0);
    for f in 0..m.frames as usize {
        let mut by = vec![[0.0f32; 3]; vertices.map_or(0, |v| *v as usize + 1)];
        for (s, on) in m.shapes.iter().zip(&m.weights[f * m.shapes.len()..]) {
            for (v, o) in s.vertices.iter().zip(s.offsets.as_chunks::<3>().0) {
                for k in 0..3 {
                    by[*v as usize][k] += o[k] * on;
                }
            }
        }
        for (v, by) in by.iter().enumerate() {
            let far = by.iter().map(|x| x * x).sum::<f32>().sqrt() * 1000.0;
            if far > worst.0 {
                worst = (far, v, f);
            }
        }
    }
    println!(
        "shapes alone move vertex {} by {:.1} mm in frame {}",
        worst.1, worst.0, worst.2
    );
    println!("as JSON {} kB", serde_json::to_string(&m)?.len() / 1000);
    Ok(())
}
