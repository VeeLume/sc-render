//! Reads of a texture only the levels a view draws.
//!
//! A texture is split over files: `x.dds` has the header and the small levels,
//! `x.dds.1` and up a larger one each, and `x.dds.a`, `x.dds.1a` and up the
//! same for its gloss. `sc_extract::Texture::read` unpacks all of them, up to
//! 8192 texels wide, and looks for eight of each kind. Every look, for a file
//! that is there or not, goes through the archive's list from its start: 1.4
//! million names, 2 ms. Of the time a texture took to load that was nine tenths.
//!
//! Both belong in sc-holotable. Once its `AssetSource` finds a file without
//! going through the list and `Texture::read` takes a size, this file can go.

use std::sync::OnceLock;

use sc_extract::{AssetSource, Error, Texture};

const MAGIC: &[u8; 4] = b"DDS ";

/// Where the texture files are in the archive's list, looked up on first use.
#[derive(Default)]
pub(crate) struct TextureFiles {
    /// [`key`] of the name and place in the list, in order.
    listed: OnceLock<Vec<(u64, u32)>>,
}

/// A texture without the levels that are too large.
pub(crate) struct TextureLevels {
    /// A whole DDS file of the levels read.
    pub dds: Vec<u8>,
    /// The gloss, when it was asked for and is kept apart.
    pub gloss: Option<Vec<u8>>,
    /// The width of the texture's own largest level.
    pub full_width: u32,
    pub srgb: bool,
}

impl TextureFiles {
    /// The levels of the texture at `path` no wider or taller than `max_size`
    /// (its smallest, if all are), with its `gloss` or without.
    pub(crate) fn read(
        &self,
        source: &AssetSource,
        path: &str,
        gloss: bool,
        max_size: u32,
    ) -> sc_extract::Result<TextureLevels> {
        // Nothing to look in: a cooked index, which finds its files itself.
        if !source.holds_file_list() {
            return Texture::read(source, path).map(|t| TextureLevels {
                full_width: t.width(),
                srgb: t.is_srgb(),
                dds: t.dds,
                gloss: t.alpha.filter(|_| gloss),
            });
        }
        let bare = dds_path(path);
        // Nearly all are under `Data\`; the engine's own are not.
        let names = [format!("Data\\{bare}"), bare];
        let base = names.iter().find(|n| self.find(source, n).is_some());
        let base = base.ok_or_else(|| Error::FileNotInP4k(names[0].clone()))?;
        let read = |suffix: &str| self.read_file(source, &format!("{base}{suffix}"));
        let head = read("").ok_or_else(|| Error::FileNotInP4k(base.clone()))??;
        if head.len() < 128 || !head.starts_with(MAGIC) {
            return Err(Error::Texture("not a DDS file".into()));
        }
        let whole = Texture {
            dds: head,
            alpha: None,
        };
        let (full_width, srgb) = (whole.width(), whole.is_srgb());
        let gloss = match gloss.then(|| read(".a")).flatten().transpose()? {
            // Usually without the four bytes every other DDS file starts with.
            Some(a) if a.starts_with(&124u32.to_le_bytes()) => Some([MAGIC, &a[..]].concat()),
            a => a.filter(|a| a.starts_with(MAGIC)),
        };
        let level = |n: u32, kind: &str| read(&format!(".{n}{kind}"));
        let has = |n: u32, kind: &str| self.find(source, &format!("{base}.{n}{kind}")).is_some();
        Ok(TextureLevels {
            dds: join(whole.dds, max_size, |n| has(n, ""), |n| level(n, ""))?,
            gloss: gloss
                .map(|a| join(a, max_size, |n| has(n, "a"), |n| level(n, "a")))
                .transpose()?,
            full_width,
            srgb,
        })
    }

    fn read_file(&self, source: &AssetSource, name: &str) -> Option<sc_extract::Result<Vec<u8>>> {
        let entry = source.archive()?.get(self.find(source, name)? as usize)?;
        Some(source.read_entry(&entry))
    }

    /// Where in the archive's list the texture file `name` is.
    fn find(&self, source: &AssetSource, name: &str) -> Option<u32> {
        let archive = source.archive()?;
        let listed = self.listed.get_or_init(|| {
            let mut all: Vec<_> = (0..)
                .zip(archive.iter())
                .filter(|(_, e)| is_texture(e.name))
                .map(|(i, e)| (key(e.name), i))
                .collect();
            all.sort_unstable();
            all.shrink_to_fit();
            all
        });
        let wanted = key(name);
        let from = listed.partition_point(|(key, _)| *key < wanted);
        let same_key = listed[from..].iter().take_while(|(key, _)| *key == wanted);
        let mut places = same_key.map(|(_, i)| *i);
        places.find(|i| {
            let entry = archive.get(*i as usize);
            entry.is_some_and(|e| e.name.eq_ignore_ascii_case(name))
        })
    }
}

/// `x.dds`, and what is split off from it.
fn is_texture(name: &str) -> bool {
    let mut ends = name.rsplit('.');
    let mut dds = || ends.next().is_some_and(|e| e.eq_ignore_ascii_case("dds"));
    dds() || dds()
}

/// FNV-1a, upper and lower case alike.
fn key(name: &str) -> u64 {
    name.bytes().fold(0xcbf2_9ce4_8422_2325, |hash, b| {
        (hash ^ u64::from(b.to_ascii_lowercase())).wrapping_mul(0x0100_0000_01b3)
    })
}

/// The `.dds` a material means by `path` (`.tif`, `.dds` or neither, with
/// `Data/` or without), as the archive writes it but without its `Data\`.
fn dds_path(path: &str) -> String {
    let path = path.replace('/', "\\");
    let path = path.trim_start_matches('\\');
    let bare = match path.split_at_checked(5) {
        Some((data, rest)) if data.eq_ignore_ascii_case("data\\") => rest,
        _ => path,
    };
    let stem = match bare.rsplit_once('.') {
        Some((stem, end)) if !end.contains('\\') => stem,
        _ => bare,
    };
    format!("{stem}.dds")
}

/// `head`, a file's header and small levels, with the larger ones that are kept
/// apart, but for those over `max_size`. Of these the highest number is the largest.
fn join(
    mut head: Vec<u8>,
    max_size: u32,
    has: impl Fn(u32) -> bool,
    read: impl Fn(u32) -> Option<sc_extract::Result<Vec<u8>>>,
) -> sc_extract::Result<Vec<u8>> {
    const HEIGHT: usize = 12;
    const WIDTH: usize = 16;
    const LEVELS: usize = 28;
    let header = match head.get(84..88) {
        Some(b"DX10") => 148,
        _ => 128,
    };
    if head.len() < header {
        return Err(Error::Texture("truncated header".into()));
    }
    let small = head.split_off(header);
    let number = |at: usize| u32::from_le_bytes(std::array::from_fn(|i| head[at + i]));
    let (width, height, levels) = (number(WIDTH), number(HEIGHT), number(LEVELS));
    let apart: Vec<u32> = (1..=8).rev().filter(|n| has(*n)).collect();
    let too_large = (0..levels.saturating_sub(1))
        .take_while(|i| (width >> i).max(height >> i) > max_size)
        .count()
        .min(apart.len());
    if too_large > 0 {
        let now = [
            (WIDTH, (width >> too_large).max(1)),
            (HEIGHT, (height >> too_large).max(1)),
            (LEVELS, levels - too_large as u32),
        ];
        for (at, value) in now {
            head[at..at + 4].copy_from_slice(&value.to_le_bytes());
        }
    }
    for n in &apart[too_large..] {
        if let Some(level) = read(*n) {
            head.extend(level?);
        }
    }
    head.extend(small);
    Ok(head)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_found_however_a_material_writes_it() {
        let archived = "Textures\\a\\b_diff.dds";
        for path in [
            "Textures/a/b_diff.tif",
            "/data/Textures\\a/b_diff.dds",
            "Data/Textures/a/b_diff",
        ] {
            assert!(dds_path(path).eq_ignore_ascii_case(archived), "{path}");
        }
        assert_eq!(key("Data\\A.dds"), key("data\\a.DDS"));
        assert!(["x.dds", "x.DDS.7", "x.dds.a", "x.dds.7a"].map(is_texture) == [true; 4]);
        assert!(!is_texture("x.mtl") && !is_texture("x.dds.meta.xml"));
    }

    /// The header of a 64 x 32 texture of 7 levels, the 2 largest apart.
    fn head() -> Vec<u8> {
        let mut head = vec![0; 128];
        head[..4].copy_from_slice(MAGIC);
        head[12] = 32;
        head[16] = 64;
        head[28] = 7;
        head.extend(b"small");
        head
    }

    fn joined(max_size: u32) -> (Vec<u32>, Vec<u8>) {
        let level = |n: u32| Some(Ok(format!("<{n}>").into_bytes()));
        let all = join(head(), max_size, |n| n <= 2, level).unwrap();
        let t = Texture {
            dds: all[..128].to_vec(),
            alpha: None,
        };
        (
            vec![t.width(), t.height(), t.mip_count()],
            all[128..].into(),
        )
    }

    #[test]
    fn levels_are_joined_largest_first_and_too_large_ones_left_out() {
        assert_eq!(joined(64), (vec![64, 32, 7], b"<2><1>small".to_vec()));
        assert_eq!(joined(32), (vec![32, 16, 6], b"<1>small".to_vec()));
        // Those in the file itself stay, whatever their size.
        assert_eq!(joined(4), (vec![16, 8, 5], b"small".to_vec()));
    }
}
