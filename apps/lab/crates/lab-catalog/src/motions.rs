//! Every animation the game has for a body, to try out in the lab. The ones
//! the renderer offers are `SceneItem.motions`.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};

use sc_extract::AnimationClips;
use sc_render::Assets;

use crate::Body;

/// The animations of a body, sorted by name: `.caf` files, and those packed in
/// a `.dba` as `<file>.dba#<name>.caf` (`Assets::motion` takes both). Reading
/// the packed ones takes seconds, so the lists are kept.
pub fn motions(assets: &Assets, body: Body) -> Vec<String> {
    static LISTS: [OnceLock<Vec<String>>; 2] = [const { OnceLock::new() }; 2];
    let (list, folder) = match body {
        Body::Female => (&LISTS[0], "animations/characters/human/female_v2/"),
        Body::Male => (&LISTS[1], "animations/characters/human/male_v7/"),
    };
    list.get_or_init(|| read(assets, folder)).clone()
}

fn read(assets: &Assets, folder: &str) -> Vec<String> {
    let (mut clips, mut packs) = (Vec::new(), Vec::new());
    for entry in assets.source().find(|n| {
        let n = n.as_bytes();
        let end = &n[n.len().saturating_sub(4)..];
        end.eq_ignore_ascii_case(b".caf") || end.eq_ignore_ascii_case(b".dba")
    }) {
        let Some(path) = below(entry.name, folder) else {
            continue;
        };
        if path.ends_with(".dba") {
            packs.push(path);
        } else {
            clips.push(path);
        }
    }

    let (next, packed) = (AtomicUsize::new(0), Mutex::new(Vec::new()));
    std::thread::scope(|s| {
        for _ in 0..6 {
            s.spawn(|| {
                while let Some(pack) = packs.get(next.fetch_add(1, Ordering::Relaxed)) {
                    let Ok(read) = AnimationClips::read(assets.source(), pack) else {
                        continue;
                    };
                    let names = read.clips.iter().filter_map(|c| below(&c.name, folder));
                    packed
                        .lock()
                        .expect("list lock")
                        .extend(names.map(|n| format!("{pack}#{n}")));
                }
            });
        }
    });
    clips.extend(packed.into_inner().expect("list lock"));

    let name = |c: &String| c[c.find('#').map_or(0, |i| i + 1)..].to_string();
    clips.sort_by_cached_key(name);
    clips.dedup_by_key(|c| name(c));
    clips
}

/// The path in the game's lower case, without the archive's `Data`; `None`
/// outside `folder`.
fn below(path: &str, folder: &str) -> Option<String> {
    let path = path.replace('\\', "/").to_ascii_lowercase();
    let path = path.strip_prefix("data/").unwrap_or(&path);
    path.starts_with(folder).then(|| path.to_string())
}

#[cfg(test)]
mod tests {
    use super::below;

    #[test]
    fn a_path_is_below_the_folder() {
        let folder = "animations/characters/human/male_v7/";
        assert_eq!(
            below(
                "Data\\Animations\\Characters\\Human\\male_v7\\a.CAF",
                folder
            )
            .as_deref(),
            Some("animations/characters/human/male_v7/a.caf")
        );
        assert_eq!(below("animations/spaceships/a.caf", folder), None);
    }
}
