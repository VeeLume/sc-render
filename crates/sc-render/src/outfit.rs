//! Trying items on: a shop mannequin ([`mannequin_scene`]) or a character
//! ([`character_scene`]) wearing a set of items. The mannequin is the game's
//! own: the player's skeleton, a body and head in the mannequin material.
//!
//! The worn items come as a flat list; each finds its place by item type, the
//! way the game's ports accept them: clothing on the body, armor on the
//! undersuit, a backpack on the chest armor.

use sc_extract::{CharacterDefinition, Guid, RecordCollection};
use sc_items::Items;
use sc_items_visuals::{Attached, Body, LoadoutEntry, Palettes, Part, Scene, Visuals};

use crate::follow_tags;

/// The records a mannequin is made of.
struct Figure {
    /// `<g>_human_mannequin_clothing_base`: the bare skeleton.
    actor: &'static str,
    /// `<g>_body_mannequin`.
    body: &'static str,
    /// `female07_t2_head_mannequin`, `male09_t1_head_mannequin`.
    head: &'static str,
}

const FEMALE: Figure = Figure {
    actor: "4009ce13-87eb-4ce7-aa65-74f20ccff92f",
    body: "f0b720fc-6d20-44e4-8e2c-bea85b8f2ede",
    head: "2135a9eb-7c81-4d31-853c-06d12ebcb550",
};

const MALE: Figure = Figure {
    actor: "8fa0ae63-afd3-4379-b508-834ee05f855b",
    body: "45926cac-aec0-447d-bea6-0e80b67ee953",
    head: "d368556e-efc4-440f-96d1-4f137dd1b098",
};

/// Whether an actor is one of the two shop mannequins.
pub(crate) fn is_mannequin(actor: Guid) -> bool {
    [FEMALE, MALE]
        .iter()
        .any(|f| f.actor.parse().is_ok_and(|a: Guid| a == actor))
}

/// `Head_Eyes_Mannequin`.
const EYES: &str = "b4649671-b4d7-47b4-9c92-0c5412fded17";
/// `mannequin_undersuit`, for either body.
const UNDERSUIT: &str = "dfbdc811-8ab1-45ea-83e3-2a71cd6df407";
/// The geometry tags with which the mannequin's body and head ask for the
/// mannequin material.
const MATERIAL_TAGS: [&str; 2] = ["body_mannequin", "skinVar_mannequin"];

/// Item type, and the ports that take it (checked against the ports' accepted
/// types on LIVE 4.10). In the order things are put on: what offers a port
/// comes before what needs it.
const SLOTS: [(&str, &[&str]); 16] = [
    ("Char_Armor_Undersuit", &["Armor_Undersuit"]),
    ("Char_Armor_Torso", &["Armor_Torso"]),
    ("Char_Armor_Arms", &["Armor_Arms"]),
    ("Char_Armor_Legs", &["Armor_Legs"]),
    ("Char_Armor_Helmet", &["Armor_Helmet"]),
    ("Char_Armor_Backpack", &["backpack"]),
    ("Char_Clothing_Backpack", &["backpack"]),
    ("Char_Clothing_Torso_0", &["Clothing_Torso_0"]),
    ("Char_Clothing_Torso_1", &["Clothing_Torso_1"]),
    ("Char_Clothing_Torso_2", &["Clothing_Torso2"]),
    ("Char_Clothing_Legs", &["Clothing_Legs"]),
    ("Char_Clothing_Feet", &["Clothing_Feet"]),
    ("Char_Clothing_Hands", &["Clothing_Hands"]),
    ("Char_Clothing_Hat", &["Hat_ItemPort", "Clothing_Helmet"]),
    ("Char_Clothing_Liner", &["Liner_ItemPort"]),
    ("Char_Accessory_Eyes", &["Eye_Accessories_ItemPort"]),
];

/// Types that go on an undersuit.
const NEEDS_UNDERSUIT: [&str; 4] = [
    "Char_Armor_Torso",
    "Char_Armor_Arms",
    "Char_Armor_Legs",
    "Char_Armor_Helmet",
];

/// The clothes an undersuit rules out, and that rule it out. Hats and eyewear
/// go with either.
///
/// This is how the game behaves; no attribute says it. `HiddenParts` comes
/// closest, but only a quarter of the undersuits name the legs, feet and hands
/// there, none the torso, and no garment names the undersuit (LIVE 4.10).
const BODY_CLOTHES: [&str; 6] = [
    "Char_Clothing_Torso_0",
    "Char_Clothing_Torso_1",
    "Char_Clothing_Torso_2",
    "Char_Clothing_Legs",
    "Char_Clothing_Feet",
    "Char_Clothing_Hands",
];

/// One at a time: a hat pokes through a helmet. Our choice, the data does not
/// say.
const HEADGEAR: [&str; 2] = ["Char_Armor_Helmet", "Char_Clothing_Hat"];

/// Someone wearing a set of items.
#[derive(Debug, Clone)]
pub struct Outfit {
    /// For [`SceneItem::new`](crate::SceneItem::new) with the actor's own item
    /// and visual (`root.item`), then [`SceneItem::dress`](crate::SceneItem::dress).
    pub scene: Scene,
    /// Items not worn: not something to wear, without a model for this body,
    /// replaced by a later one, or without a place (a backpack needs chest
    /// armor that takes one).
    pub left_out: Vec<Guid>,
}

/// The mannequin for `body` wearing `worn`, each item with its default loadout.
///
/// `worn` is in the order things are put on: a later item replaces an earlier
/// one in its slot, armor takes off clothes and clothes take off armor. Armor
/// without an undersuit among `worn` gets a plain grey one. `None` when the
/// game data has no such mannequin.
pub fn mannequin_scene(
    visuals: &Visuals,
    palettes: &Palettes,
    items: &Items,
    body: Body,
    worn: &[Guid],
    read_cdf: impl FnMut(&str) -> Result<CharacterDefinition, String>,
) -> Option<Outfit> {
    let figure = match body {
        Body::Female => FEMALE,
        Body::Male => MALE,
    };
    let id = |s: &str| s.parse::<Guid>().ok();
    let head = Attached {
        port: "Head_ItemPort".into(),
        item: id(figure.head)?,
        children: Some(vec![Attached {
            port: "Eyes_ItemPort".into(),
            item: id(EYES)?,
            children: Some(Vec::new()),
        }]),
    };
    let actor = Attached {
        port: String::new(),
        item: id(figure.actor)?,
        children: Some(vec![Attached {
            port: "Body_ItemPort".into(),
            item: id(figure.body)?,
            children: Some(vec![head]),
        }]),
    };
    let mut outfit = character_scene(visuals, palettes, items, body, actor, worn, read_cdf)?;
    for a in &mut outfit.scene.root.attachments {
        paint(&mut a.part, visuals, body, &[id(figure.head)?, id(EYES)?]);
    }
    Some(outfit)
}

/// A character wearing `worn` (see [`mannequin_scene`]) instead of what it has
/// on. `character` is the actor with its body, head, hair and so on attached;
/// its own clothes and armor, with all that hangs on them, are taken off.
pub fn character_scene(
    visuals: &Visuals,
    palettes: &Palettes,
    items: &Items,
    body: Body,
    mut character: Attached,
    worn: &[Guid],
    read_cdf: impl FnMut(&str) -> Result<CharacterDefinition, String>,
) -> Option<Outfit> {
    let wardrobe = (visuals, items);
    let (worn, no_model): (Vec<Guid>, Vec<Guid>) =
        worn.iter().partition(|g| has_model(visuals, g, body));
    take_off(&mut character, &wardrobe);
    let mut left_out = put_on(&mut character, &worn, UNDERSUIT.parse().ok()?, &wardrobe);
    left_out.extend(no_model);
    let mut scene = visuals.scene(
        palettes,
        &character.item,
        character.children.as_deref(),
        body,
        read_cdf,
    )?;
    follow_tags(&mut scene, visuals, items, body);
    Some(Outfit { scene, left_out })
}

/// Whether an item has something to draw on `body`. Thirty of the hats have a
/// model for men only (LIVE 4.10); their recipe falls back to the box they are
/// sold in, a `.cgf`, where what is worn is skinned, rigged or a `.cga`.
fn has_model(visuals: &Visuals, item: &Guid, body: Body) -> bool {
    let look = visuals.get(item).and_then(|v| v.look(&[body.tag()]));
    look.is_some_and(|l| !l.geometry.to_ascii_lowercase().ends_with(".cgf"))
}

/// Give the body, and those of `also` hanging on it, the mannequin material.
fn paint(body: &mut Part, visuals: &Visuals, sex: Body, also: &[Guid]) {
    let tags = [MATERIAL_TAGS[0], MATERIAL_TAGS[1], sex.tag()];
    let Some(material) = body
        .item
        .and_then(|g| visuals.get(&g)?.look(&tags)?.material)
    else {
        return;
    };
    fn set(part: &mut Part, material: &str, also: &[Guid]) {
        for piece in part.pieces.iter_mut().chain(&mut part.palette_from) {
            piece.material = Some(material.to_string());
        }
        for a in &mut part.attachments {
            if a.part.item.is_some_and(|g| also.contains(&g)) {
                set(&mut a.part, material, also);
            }
        }
    }
    set(body, &material, also);
}

/// What [`put_on`] asks about an item.
trait Wardrobe {
    /// Its item type, as the DataCore spells it.
    fn kind(&self, item: &Guid) -> Option<&str>;
    fn has_port(&self, item: &Guid, port: &str) -> bool;
    fn default_loadout(&self, item: &Guid) -> Vec<Attached>;
}

impl Wardrobe for (&Visuals, &Items) {
    fn kind(&self, item: &Guid) -> Option<&str> {
        self.0.get(item)?;
        Some(self.1.get(item)?.item_type.as_dcb_str())
    }

    fn has_port(&self, item: &Guid, port: &str) -> bool {
        self.0.get(item).is_some_and(|v| v.port(port).is_some())
    }

    fn default_loadout(&self, item: &Guid) -> Vec<Attached> {
        fn convert(entries: &[LoadoutEntry]) -> Vec<Attached> {
            entries
                .iter()
                .filter_map(|e| {
                    Some(Attached {
                        port: e.port.clone(),
                        item: e.item?,
                        children: (!e.children.is_empty()).then(|| convert(&e.children)),
                    })
                })
                .collect()
        }
        self.0
            .get(item)
            .map_or_else(Vec::new, |v| convert(&v.default_loadout))
    }
}

/// The ports that take items of type `kind`, and its place in the dressing order.
fn slot(kind: Option<&str>) -> Option<(usize, &'static [&'static str])> {
    let i = SLOTS.iter().position(|(k, _)| Some(*k) == kind)?;
    Some((i, SLOTS[i].1))
}

/// Whether two items cannot be worn together.
fn exclude(a: &str, b: &str) -> bool {
    let suit = |k| k == SLOTS[0].0 || NEEDS_UNDERSUIT.contains(&k);
    let clothes = |k| BODY_CLOTHES.contains(&k);
    slot(Some(a)).map(|s| s.1) == slot(Some(b)).map(|s| s.1)
        || (suit(a) && clothes(b))
        || (clothes(a) && suit(b))
        || (HEADGEAR.contains(&a) && HEADGEAR.contains(&b))
}

/// Remove every wearable from `on`, with what hangs on it.
fn take_off(on: &mut Attached, wardrobe: &impl Wardrobe) {
    if let Some(children) = &mut on.children {
        children.retain(|c| slot(wardrobe.kind(&c.item)).is_none());
        for c in children {
            take_off(c, wardrobe);
        }
    }
}

/// Hang `worn` on `body` and on each other; returns what is not worn.
/// `undersuit` is worn when something needs one and `worn` has none.
fn put_on(
    body: &mut Attached,
    worn: &[Guid],
    undersuit: Guid,
    wardrobe: &impl Wardrobe,
) -> Vec<Guid> {
    let kind = |g: &Guid| wardrobe.kind(g).unwrap_or_default();
    let mut left_out = Vec::new();
    let mut order: Vec<Guid> = Vec::new();
    // The last one put on stays.
    for item in worn.iter().rev() {
        let wearable = slot(wardrobe.kind(item)).is_some();
        if wearable && !order.iter().any(|o| exclude(kind(o), kind(item))) {
            order.push(*item);
        } else {
            left_out.push(*item);
        }
    }
    if order.iter().any(|g| NEEDS_UNDERSUIT.contains(&kind(g)))
        && !order.iter().any(|g| kind(g) == SLOTS[0].0)
    {
        order.push(undersuit);
    }
    order.sort_by_key(|g| slot(wardrobe.kind(g)).map(|s| s.0));
    for item in order {
        let ports = slot(wardrobe.kind(&item)).map_or(&[][..], |s| s.1);
        if !ports.iter().any(|port| hang(body, port, &item, wardrobe)) {
            left_out.push(item);
        }
    }
    left_out
}

/// Attach `item` at the first free `port` on `on` or anything it carries.
fn hang(on: &mut Attached, port: &str, item: &Guid, wardrobe: &impl Wardrobe) -> bool {
    let has_port = wardrobe.has_port(&on.item, port);
    let children = on
        .children
        .get_or_insert_with(|| wardrobe.default_loadout(&on.item));
    if has_port && !children.iter().any(|c| c.port.eq_ignore_ascii_case(port)) {
        children.push(Attached {
            port: port.to_string(),
            item: *item,
            children: None,
        });
        return true;
    }
    children.iter_mut().any(|c| hang(c, port, item, wardrobe))
}

#[cfg(test)]
mod tests {
    use super::*;

    const BODY: u8 = 1;
    const GREY: u8 = 2;
    const SUIT: u8 = 3;
    const CORE: u8 = 4;
    const PACK: u8 = 5;
    const SHIRT: u8 = 6;
    const SHIRT_2: u8 = 7;
    const GUN: u8 = 8;
    const PEN: u8 = 9;
    const HAT: u8 = 10;
    const HELMET: u8 = 11;

    fn guid(n: u8) -> Guid {
        format!("00000000-0000-0000-0000-0000000000{n:02x}")
            .parse()
            .expect("guid")
    }

    struct Fake;

    impl Wardrobe for Fake {
        fn kind(&self, item: &Guid) -> Option<&str> {
            let kinds = [
                (GREY, "Char_Armor_Undersuit"),
                (SUIT, "Char_Armor_Undersuit"),
                (CORE, "Char_Armor_Torso"),
                (PACK, "Char_Armor_Backpack"),
                (SHIRT, "Char_Clothing_Torso_0"),
                (SHIRT_2, "Char_Clothing_Torso_0"),
                (GUN, "WeaponPersonal"),
                (HAT, "Char_Clothing_Hat"),
                (HELMET, "Char_Armor_Helmet"),
            ];
            kinds.iter().find(|(n, _)| guid(*n) == *item).map(|k| k.1)
        }

        fn has_port(&self, item: &Guid, port: &str) -> bool {
            let ports = [
                (BODY, "Armor_Undersuit"),
                (BODY, "Clothing_Torso_0"),
                (BODY, "Hat_ItemPort"),
                (GREY, "Armor_Torso"),
                (SUIT, "Armor_Torso"),
                (SUIT, "Armor_Helmet"),
                (CORE, "backpack"),
            ];
            ports.iter().any(|(n, p)| guid(*n) == *item && *p == port)
        }

        fn default_loadout(&self, item: &Guid) -> Vec<Attached> {
            if *item != guid(SUIT) {
                return Vec::new();
            }
            vec![Attached {
                port: "medPen_attach_1".into(),
                item: guid(PEN),
                children: None,
            }]
        }
    }

    /// The tree as `item(children)`, and what was left out.
    fn dressed(worn: &[u8]) -> (String, Vec<Guid>) {
        fn show(a: &Attached) -> String {
            let n = (1..=HELMET).find(|n| guid(*n) == a.item).expect("known");
            let on: Vec<String> = a.children.iter().flatten().map(show).collect();
            if on.is_empty() {
                n.to_string()
            } else {
                format!("{n}({})", on.join(" "))
            }
        }
        let mut body = Attached {
            port: String::new(),
            item: guid(BODY),
            children: Some(Vec::new()),
        };
        let worn: Vec<Guid> = worn.iter().map(|n| guid(*n)).collect();
        let left_out = put_on(&mut body, &worn, guid(GREY), &Fake);
        (show(&body), left_out)
    }

    #[test]
    fn items_find_their_place_whatever_the_order() {
        // The suit keeps its default loadout beside the armor.
        assert_eq!(dressed(&[PACK, CORE, SUIT]).0, "1(3(9 4(5)))");
        assert_eq!(dressed(&[SHIRT]), ("1(6)".into(), vec![]));
    }

    #[test]
    fn armor_alone_goes_on_the_grey_undersuit() {
        assert_eq!(dressed(&[CORE]), ("1(2(4))".into(), vec![]));
    }

    #[test]
    fn the_last_one_put_on_stays() {
        assert_eq!(
            dressed(&[SHIRT, SHIRT_2]),
            ("1(7)".into(), vec![guid(SHIRT)])
        );
        // Undersuit and clothes rule each other out; a hat goes with either,
        // but not with a helmet.
        // The suit's own loadout stays unlisted, which means the default one.
        assert_eq!(
            dressed(&[HAT, SHIRT, SUIT]),
            ("1(3 10)".into(), vec![guid(SHIRT)])
        );
        assert_eq!(
            dressed(&[HAT, SUIT, CORE, PACK, SHIRT]),
            ("1(6 10)".into(), vec![guid(CORE), guid(SUIT), guid(PACK)])
        );
        assert_eq!(
            dressed(&[SUIT, HAT, HELMET]),
            ("1(3(9 11))".into(), vec![guid(HAT)])
        );
        // Armor takes the clothes off even before it has an undersuit.
        assert_eq!(
            dressed(&[SHIRT, CORE]),
            ("1(2(4))".into(), vec![guid(SHIRT)])
        );
    }

    #[test]
    fn what_does_not_fit_is_reported() {
        assert_eq!(
            dressed(&[SHIRT, GUN, PACK]),
            ("1(6)".into(), vec![guid(GUN), guid(PACK)])
        );
    }

    #[test]
    fn a_character_loses_only_what_it_wears() {
        let on = |n, children| Attached {
            port: String::new(),
            item: guid(n),
            children: Some(children),
        };
        let mut body = on(
            BODY,
            vec![
                on(SUIT, vec![on(CORE, vec![])]),
                on(PEN, vec![on(HAT, vec![])]),
            ],
        );
        take_off(&mut body, &Fake);
        let left = body.children.expect("children");
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].item, guid(PEN));
        assert!(left[0].children.as_ref().is_some_and(Vec::is_empty));
    }
}
