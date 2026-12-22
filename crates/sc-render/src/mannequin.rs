//! A shop mannequin wearing a set of items. The figure is the game's own: the
//! player's skeleton, a body and head in the mannequin material, and a plain
//! grey undersuit for armor worn without one.
//!
//! [`mannequin_scene`] takes the worn items as a flat list and finds each its
//! place by item type, the way the game's ports accept them: clothing on the
//! body, armor on the undersuit, a backpack on the chest armor.

use sc_extract::{CharacterDefinition, Guid, RecordCollection};
use sc_items::Items;
use sc_items_visuals::{Attached, Body, LoadoutEntry, Palettes, Part, Scene, Visuals};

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

/// A dressed mannequin.
#[derive(Debug, Clone)]
pub struct Mannequin {
    /// For [`SceneItem::new`](crate::SceneItem::new) with the actor's own item
    /// and visual (`root.item`), then [`SceneItem::dress`](crate::SceneItem::dress).
    pub scene: Scene,
    /// Worn items that found no place: not something to wear, a slot already
    /// taken, or an undersuit without a port for the piece.
    pub left_out: Vec<Guid>,
}

/// The mannequin for `body` wearing `worn`, each with its default loadout.
/// Armor without an undersuit among `worn` gets the plain grey one. `None`
/// when the game data has no such mannequin.
pub fn mannequin_scene(
    visuals: &Visuals,
    palettes: &Palettes,
    items: &Items,
    body: Body,
    worn: &[Guid],
    read_cdf: impl FnMut(&str) -> Result<CharacterDefinition, String>,
) -> Option<Mannequin> {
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
    let mut figure_body = Attached {
        port: "Body_ItemPort".into(),
        item: id(figure.body)?,
        children: Some(vec![head]),
    };
    let left_out = put_on(&mut figure_body, worn, id(UNDERSUIT)?, &(visuals, items));
    let mut scene = visuals.scene(
        palettes,
        &id(figure.actor)?,
        Some(&[figure_body]),
        body,
        read_cdf,
    )?;
    for a in &mut scene.root.attachments {
        paint(&mut a.part, visuals, body, &[id(figure.head)?, id(EYES)?]);
    }
    Some(Mannequin { scene, left_out })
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
        for piece in &mut part.pieces {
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

/// Hang `worn` on `body` and on each other; returns what found no place.
/// `undersuit` is worn when something needs one and `worn` has none.
fn put_on(
    body: &mut Attached,
    worn: &[Guid],
    undersuit: Guid,
    wardrobe: &impl Wardrobe,
) -> Vec<Guid> {
    let kind = |g: &Guid| wardrobe.kind(g).unwrap_or_default();
    let mut order = worn.to_vec();
    if order.iter().any(|g| NEEDS_UNDERSUIT.contains(&kind(g)))
        && !order.iter().any(|g| kind(g) == SLOTS[0].0)
    {
        order.insert(0, undersuit);
    }
    let rank = |g: &Guid| SLOTS.iter().position(|(k, _)| *k == kind(g));
    // Stable: of two items for one slot, the first keeps it.
    order.sort_by_key(|g| rank(g).unwrap_or(SLOTS.len()));
    order
        .into_iter()
        .filter(|item| {
            let ports = rank(item).map_or(&[][..], |r| SLOTS[r].1);
            !ports.iter().any(|port| hang(body, port, item, wardrobe))
        })
        .collect()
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
            ];
            kinds.iter().find(|(n, _)| guid(*n) == *item).map(|k| k.1)
        }

        fn has_port(&self, item: &Guid, port: &str) -> bool {
            let ports = [
                (BODY, "Armor_Undersuit"),
                (BODY, "Clothing_Torso_0"),
                (GREY, "Armor_Torso"),
                (SUIT, "Armor_Torso"),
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
            let n = (1..=9).find(|n| guid(*n) == a.item).expect("known");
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
    fn what_does_not_fit_is_reported() {
        let (tree, left_out) = dressed(&[SHIRT, SHIRT_2, GUN, PACK]);
        assert_eq!(tree, "1(6)");
        assert_eq!(left_out, [guid(PACK), guid(SHIRT_2), guid(GUN)]);
    }
}
