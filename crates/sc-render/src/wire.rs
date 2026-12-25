//! What a page fetches as bytes, and how it is laid out: numbers as
//! little-endian `u32`, then the data. The package reads it in `decode.ts`,
//! whoever serves it.

use std::collections::HashMap;

use crate::{Assets, Motion, MotionStep, TextureKind};

/// The largest side of a texture asked for without `max`.
const MAX_TEXTURE: u32 = 1024;

/// A request's query, decoded.
pub fn query(text: &str) -> HashMap<String, String> {
    text.split('&')
        .filter_map(|kv| kv.split_once('='))
        .map(|(k, v)| {
            let v = urlencoding::decode(v).map(|v| v.into_owned());
            (k.to_string(), v.unwrap_or_default())
        })
        .collect()
}

/// The bytes of a route: `hue_lut`, `surroundings`, `motion`,
/// `motion_chain` or `texture`.
pub fn answer(
    assets: &Assets,
    route: &str,
    query: &HashMap<String, String>,
) -> Result<Vec<u8>, String> {
    let get = |k: &str| {
        let v = query.get(k).map(String::as_str);
        v.ok_or_else(|| format!("missing {k}"))
    };
    let text = |e: crate::Error| e.to_string();
    Ok(match route {
        "hue_lut" => {
            let v = assets.hue_lut().map_err(text)?;
            packed(&[v.width, v.height, v.depth], [v.data.as_slice()])
        }
        "surroundings" => {
            let v = assets
                .surroundings(get("path")?, get("file")?)
                .map_err(text)?;
            packed(&[v.width, v.height], [v.data.as_slice()])
        }
        "motion" => {
            let over = query.get("over").map(String::as_str);
            let m = assets
                .motion(get("skeleton")?, get("path")?, over)
                .map_err(text)?;
            packed_motion(&m)
        }
        "motion_chain" => {
            let steps: Vec<MotionStep> =
                serde_json::from_str(get("steps")?).map_err(|e| format!("steps: {e}"))?;
            let m = assets
                .motion_chain(get("skeleton")?, &steps, get("looped")? == "true")
                .map_err(text)?;
            packed_motion(&m)
        }
        "texture" => {
            let kind = match get("kind") {
                Ok("normal") => TextureKind::Normal,
                Ok("gloss") => TextureKind::Gloss,
                Ok("normal_gloss") => TextureKind::NormalGloss,
                _ => TextureKind::Color,
            };
            let max = query.get("max").and_then(|m| m.parse().ok());
            let t = assets
                .texture(get("path")?, kind, max.unwrap_or(MAX_TEXTURE))
                .map_err(text)?;
            let levels = 1 + t.mips.len() as u32;
            let mips = t.mips.iter().map(|m| m.data.as_slice());
            packed(
                &[t.width, t.height, u32::from(t.srgb), levels, t.skipped],
                std::iter::once(t.data.as_slice()).chain(mips),
            )
        }
        other => return Err(format!("unknown route {other}")),
    })
}

fn packed_motion(m: &Motion) -> Vec<u8> {
    let data: Vec<u8> = m.data.iter().flat_map(|v| v.to_le_bytes()).collect();
    packed(&[m.fps, m.frames, m.bones], [data.as_slice()])
}

fn packed<'a>(numbers: &[u32], parts: impl IntoIterator<Item = &'a [u8]> + Clone) -> Vec<u8> {
    let len: usize = parts.clone().into_iter().map(<[u8]>::len).sum();
    let mut out = Vec::with_capacity(numbers.len() * 4 + len);
    for n in numbers {
        out.extend(n.to_le_bytes());
    }
    for p in parts {
        out.extend_from_slice(p);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_come_first_then_every_part() {
        let out = packed(&[1, 258], [&[7u8, 8][..], &[9][..]]);
        assert_eq!(out, [1, 0, 0, 0, 2, 1, 0, 0, 7, 8, 9]);
    }

    #[test]
    fn a_query_is_decoded() {
        let q = query("path=a%5Cb%20c.dds&kind=normal&over");
        assert_eq!(q["path"], "a\\b c.dds");
        assert_eq!(q.len(), 2);
    }
}
