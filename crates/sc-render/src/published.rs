//! What worn items ask of each other through their tags.
//!
//! An item's `AttachDef.Tags` can publish tags to the rest of the character: a
//! word between `$` and `+` (`$hatHair++`, `$scalpVHair_60+`). Other items have
//! variants selected by them: hair has a cut for under a hat, a beard one for
//! under a mask, the scalp a material for each hair.
//!
//! `sc-items-visuals` reads only what headgear says in its clothing type, which
//! most hats leave empty (LIVE 4.10: 148 hats and masks publish a tag instead).
//! This belongs there; until it reads them, the assembled scene is put right
//! here. How many `$` and `+` a tag has looks like how far it reaches; here
//! every tag reaches the whole character.

use sc_extract::RecordCollection;
use sc_items::Items;
use sc_items_visuals::{Body, MaterialNode, Part, Scene, Visual, Visuals};

/// The tags an item's `AttachDef.Tags` publish.
fn published(tags: &[String]) -> impl Iterator<Item = &str> {
    tags.iter()
        .filter(|t| t.starts_with('$') && t.ends_with('+'))
        .map(|t| t.trim_matches(['$', '+']))
        .filter(|t| !t.is_empty())
}

/// Give every item on a character the variant the others ask for: the cut of
/// the hair under a hat. For a character assembled with
/// [`Visuals::scene`](sc_items_visuals::Visuals::scene), before
/// [`SceneItem::new`](crate::SceneItem::new);
/// [`character_scene`](crate::character_scene) has done it. Leaves anything
/// else as it is.
pub fn follow_tags(scene: &mut Scene, visuals: &Visuals, items: &Items, body: Body) {
    if !scene.is_character() {
        return;
    }
    let character = &mut scene.root;
    let mut asked = Vec::new();
    let mut known = vec![body.tag()];
    collect(character, &mut |guid| {
        if let Some(item) = items.get(guid) {
            asked.extend(published(&item.tags));
        }
        if let Some(headwear) = visuals.get(guid).and_then(|v| v.headwear.as_ref()) {
            known.extend(headwear.tags());
        }
    });
    if !asked.is_empty() {
        follow(character, "", visuals, &known, &asked);
    }
}

fn collect(part: &Part, each: &mut impl FnMut(&sc_extract::Guid)) {
    part.item.iter().for_each(&mut *each);
    for a in &part.attachments {
        collect(&a.part, each);
    }
}

/// `known` are the tags the scene was assembled with, `asked` those it missed.
fn follow(part: &mut Part, port_flags: &str, visuals: &Visuals, known: &[&str], asked: &[&str]) {
    let visual = part.item.and_then(|g| visuals.get(&g));
    // An assembly (`.cdf`) has several pieces, none of them the item's own.
    if let (Some(visual), [piece]) = (visual, &mut part.pieces[..]) {
        let before = [known, &[port_flags]].concat();
        let after = [&before, asked].concat();
        if let Some((geometry, material)) = answer(visual, &before, &after) {
            piece.geometry = geometry;
            piece.material = material;
            if part.palette_from.is_some() {
                part.palette_from = Some(piece.clone());
            }
        }
    }
    for a in &mut part.attachments {
        let flags = a
            .port
            .as_ref()
            .and_then(|p| Some(visual?.port(p)?.flags.as_str()));
        follow(
            &mut a.part,
            flags.unwrap_or_default(),
            visuals,
            known,
            asked,
        );
    }
}

/// The geometry and material `visual` takes for `after`, if they are not those
/// it takes for `before`.
fn answer(visual: &Visual, before: &[&str], after: &[&str]) -> Option<(String, Option<String>)> {
    let old = visual.look(before)?;
    let mut new = visual.look(after)?;
    // A material that was asked for wins over the geometry's own, which
    // `look` prefers: the scalp's names the material of hair 02.
    let asked = visual
        .material
        .as_ref()
        .map(|m| [before, after].map(|tags| select(m, tags)));
    if let Some([was, is @ Some(_)]) = asked
        && was != is
    {
        new.material = is.map(str::to_string);
    }
    (old != new).then_some((new.geometry, new.material))
}

/// The material of the deepest variants `tags` select; the first match counts.
fn select<'a>(node: &'a MaterialNode, tags: &[&str]) -> Option<&'a str> {
    let has = |tag: &str| {
        let mut words = tags.iter().flat_map(|t| t.split_whitespace());
        words.any(|w| w.eq_ignore_ascii_case(tag))
    };
    node.variants
        .iter()
        .find(|v| !v.tags.is_empty() && v.tags.split_whitespace().all(has))
        .and_then(|v| select(v, tags))
        .or(node.material.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sc_items_visuals::GeometryNode;

    fn geometry(tags: &str, path: &str, variants: Vec<GeometryNode>) -> GeometryNode {
        GeometryNode {
            tags: tags.into(),
            geometry: (!path.is_empty()).then(|| path.into()),
            material: None,
            palette: None,
            variants,
        }
    }

    fn material(tags: &str, path: &str, variants: Vec<MaterialNode>) -> MaterialNode {
        MaterialNode {
            tags: tags.into(),
            material: (!path.is_empty()).then(|| path.into()),
            palette: None,
            variants,
        }
    }

    fn visual(geometry: GeometryNode, material: Option<MaterialNode>) -> Visual {
        Visual {
            tags: Vec::new(),
            geometry: Some(geometry),
            material,
            geometry_tags: String::new(),
            ports: Vec::new(),
            default_loadout: Vec::new(),
            grid: None,
            animation_database: None,
            seat: None,
            headwear: None,
        }
    }

    #[test]
    fn only_dollar_words_with_a_plus_are_published() {
        let tags = "KeepsShape $hatHair++ $scalpVHair_60+ $slot_a $+";
        let tags: Vec<String> = tags.split(' ').map(str::to_string).collect();
        let found: Vec<&str> = published(&tags).collect();
        assert_eq!(found, ["hatHair", "scalpVHair_60"]);
    }

    #[test]
    fn hair_takes_the_cut_a_hat_asks_for() {
        let mut female = geometry("Female", "hair.skin", vec![]);
        female.material = Some("hair.mtl".into());
        female.variants = vec![
            geometry("hatHair", "short.skin", vec![]),
            geometry("hatHair_mask", "", vec![]),
        ];
        let hair = visual(geometry("", "", vec![female]), None);
        // The cut names no material of its own and keeps the hair's.
        assert_eq!(
            answer(&hair, &["Female"], &["Female", "HatHair"]),
            Some(("short.skin".into(), Some("hair.mtl".into())))
        );
        // Without a geometry the hair stays as it is.
        assert_eq!(
            answer(&hair, &["Female"], &["Female", "hatHair_mask"]),
            None
        );
    }

    #[test]
    fn the_scalp_takes_the_hairs_material_over_its_own() {
        let mut female = geometry("Female", "scalp.skin", vec![]);
        female.material = Some("hair_02.mtl".into());
        let materials = material(
            "",
            "",
            vec![material(
                "Female",
                "",
                vec![material("scalpVHair_60", "hair_60.mtl", vec![])],
            )],
        );
        let scalp = visual(geometry("", "", vec![female]), Some(materials));
        assert_eq!(
            answer(&scalp, &["Female"], &["Female", "scalpVHair_60"]),
            Some(("scalp.skin".into(), Some("hair_60.mtl".into())))
        );
        assert_eq!(answer(&scalp, &["Female"], &["Female", "other"]), None);
    }
}
