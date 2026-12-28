//! The lab's own data: the DataCore's items as render scenes ([`Catalog`]),
//! Starlume inventory dumps resolved against them, and saved-character
//! colours (`.chf`). An app embedding sc-render brings its own equivalent.

mod catalog;
mod face;
mod face_motion;
mod kept;
mod locations;
mod look;
mod motions;
mod poses;
mod ships;

pub use catalog::{Body, Catalog, ChildSpec, FALLBACK, InventoryNode, ItemSummary, TryOn};
pub use face_motion::{FaceRig, face_motion};
pub use locations::{location, locations};
pub use look::{CharacterFile, CharacterLook, character_files};
pub use motions::motions;
pub use poses::{PoseIndex, pose_index};
pub use ships::{
    ComponentDamage, ExposureDirection, HangarShip, HullPart, ShipComponent, ShipSummary,
    ShotResult, ShotSpec, WeaponSummary,
};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("no Star Citizen install found: {0}")]
    Discovery(String),
    #[error(transparent)]
    Extract(#[from] sc_extract::Error),
    #[error("{0}")]
    Catalog(String),
}

pub type Result<T> = std::result::Result<T, Error>;
