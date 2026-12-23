//! Playing animations on a skeleton, one laid over another.

use sc_extract::{AnimationClip, Pose, Skeleton};

use crate::Motion;

/// Whether a clip poses only part of the body and leaves the legs to another.
/// One that adds to a pose does not count: it is made for the game's stand, and
/// over another pose its hands end up elsewhere.
pub(crate) fn is_partial(clip: &AnimationClip, skeleton: &Skeleton) -> bool {
    let is_leg = |b: &&sc_extract::Bone| b.name.eq_ignore_ascii_case("LeftUpLeg");
    let leg = skeleton.bones.iter().find(is_leg);
    let left_out = leg.is_some_and(|leg| {
        clip.channels
            .iter()
            .all(|c| c.bone_hash != leg.controller_id)
    });
    !clip.additive && left_out
}

/// Leave a clip only what moves the lower spine and everything that hangs on it.
pub(crate) fn keep_upper_body(clip: &mut AnimationClip, skeleton: &Skeleton) {
    let bones = &skeleton.bones;
    let is_upper = |mut at: usize| {
        // A skeleton has far fewer levels; a file that goes round must not hang.
        for _ in 0..bones.len() {
            if bones[at].name.eq_ignore_ascii_case("Spine1") {
                return true;
            }
            match bones[at].parent {
                Some(parent) => at = parent,
                None => return false,
            }
        }
        false
    };
    let upper: std::collections::HashSet<u32> = (0..bones.len())
        .filter(|i| is_upper(*i))
        .map(|i| bones[i].controller_id)
        .collect();
    clip.channels.retain(|c| upper.contains(&c.bone_hash));
}

/// Seconds until a clip repeats; none for a held pose, which has one or two
/// equal frames.
fn length(clip: &AnimationClip) -> f32 {
    match clip.last_frame() {
        0 | 1 => 0.0,
        last => f32::from(last) / f32::from(clip.fps.max(1)),
    }
}

/// How long `base` with `top` over it runs before both are back at their start.
/// `base` keeps its pace; [`frame_at`] stretches `top` to come out even.
fn total(base: f32, top: f32) -> f32 {
    if base == 0.0 {
        top
    } else {
        base * (top / base).round().max(1.0)
    }
}

/// The frame of a clip at `at` (`0..=1`) of a whole that lasts `total` seconds.
fn frame_at(clip: &AnimationClip, at: f32, total: f32) -> f32 {
    let length = length(clip);
    if length == 0.0 {
        return 0.0;
    }
    let turns = at * (total / length).round().max(1.0);
    let turn = if at == 1.0 { 1.0 } else { turns.fract() };
    turn * f32::from(clip.last_frame())
}

/// Metres a clip may end from its start before it counts as going somewhere: a
/// step aside stays, a walk is held on the spot.
const TRAVEL: f32 = 0.5;

/// Where a clip has carried the hips at its end, along the ground; nothing for
/// one that stays. In the game the character itself goes along with it.
fn travel(skeleton: &Skeleton, stance: Option<&AnimationClip>, clip: &AnimationClip) -> [f32; 2] {
    let is_hips = |b: &sc_extract::Bone| b.name.eq_ignore_ascii_case("Hips");
    let Some(hips) = skeleton.bones.iter().position(is_hips) else {
        return [0.0; 2];
    };
    let mut pose = Pose::new(skeleton);
    let mut at = |frame: u16| {
        pose.reset();
        if let Some(stance) = stance {
            pose.apply(stance, 0.0, 1.0);
        }
        pose.apply(clip, f32::from(frame), 1.0);
        pose.model_space()[hips].position
    };
    let (from, to) = (at(0), at(clip.last_frame()));
    let way = [to[0] - from[0], to[1] - from[1]];
    if way[0].hypot(way[1]) < TRAVEL {
        return [0.0; 2];
    }
    way
}

/// `base` over the first frame of `stance`, and `top` over that.
pub(crate) fn sample(
    skeleton: &Skeleton,
    stance: Option<&AnimationClip>,
    base: Option<&AnimationClip>,
    top: Option<&AnimationClip>,
) -> Motion {
    let total = total(base.map_or(0.0, length), top.map_or(0.0, length));
    let fps = base.or(top).map_or(30, |c| u32::from(c.fps.max(1)));
    let steps = (total * fps as f32).round() as u32;
    let way = base.map_or([0.0; 2], |c| travel(skeleton, stance, c));
    let mut pose = Pose::new(skeleton);
    let mut data = Vec::with_capacity((steps as usize + 1) * skeleton.bones.len() * Motion::STRIDE);
    for step in 0..=steps {
        let at = if steps == 0 {
            0.0
        } else {
            step as f32 / steps as f32
        };
        pose.reset();
        if let Some(stance) = stance {
            pose.apply(stance, 0.0, 1.0);
        }
        for clip in base.into_iter().chain(top) {
            pose.apply(clip, frame_at(clip, at, total), 1.0);
        }
        // Part of the way gone in this round of the clip.
        let gone = base.map_or(0.0, |c| {
            frame_at(c, at, total) / f32::from(c.last_frame().max(1))
        });
        for bone in pose.model_space() {
            let [x, y, z] = bone.position;
            data.extend([x - way[0] * gone, y - way[1] * gone, z]);
            data.extend(bone.rotation);
        }
    }
    Motion {
        fps,
        frames: steps + 1,
        bones: skeleton.bones.len() as u32,
        data,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sc_extract::{BoneChannel, Keyframe};

    fn clip(last: u16) -> AnimationClip {
        AnimationClip {
            name: String::new(),
            fps: 30,
            declared_frames: None,
            additive: false,
            channels: vec![BoneChannel {
                bone_hash: 1,
                rotations: vec![Keyframe {
                    frame: last,
                    value: [0.0, 0.0, 0.0, 1.0],
                }],
                positions: Vec::new(),
            }],
        }
    }

    #[test]
    fn a_held_pose_lasts_as_long_as_what_it_lies_on() {
        let (idle, held) = (clip(300), clip(1));
        let t = total(length(&idle), length(&held));
        assert_eq!(t, 10.0);
        assert_eq!(frame_at(&held, 0.7, t), 0.0);
        assert_eq!(frame_at(&idle, 0.5, t), 150.0);
        assert_eq!(total(length(&held), length(&idle)), 10.0);
    }

    #[test]
    fn both_layers_end_where_they_start() {
        let (walk, top) = (clip(30), clip(100));
        let t = total(length(&walk), length(&top));
        assert_eq!(t, 3.0);
        for c in [&walk, &top] {
            assert_eq!(frame_at(c, 0.0, t), 0.0);
            assert_eq!(frame_at(c, 1.0, t), f32::from(c.last_frame()));
        }
        assert!((frame_at(&walk, 0.5, t) - 15.0).abs() < 0.01);
        assert!((frame_at(&top, 0.5, t) - 50.0).abs() < 0.01);
    }
}
