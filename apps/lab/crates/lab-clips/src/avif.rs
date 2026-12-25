//! AVIF: two AV1 videos in one file, the picture and how see-through it is.
//! The page encodes them, with the browser's encoder.

use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use serde::Deserialize;
use zenavif_serialize::{
    Av1CBox,
    animated::{AnimFrame, AnimatedImage, RepetitionCount},
};

use crate::{Error, Result, timing};

/// The pictures of a clip, the first of each kind whole, in base64.
#[derive(Debug, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Video {
    /// Width and height in pixels.
    pub size: u32,
    /// How long all of them show, each as long as the others.
    pub seconds: f64,
    pub colour: Vec<String>,
    /// How see-through each of them is.
    pub cover: Vec<String>,
}

fn failed(e: impl std::fmt::Display) -> Error {
    Error::Encoder("AVIF", e.to_string())
}

/// The pictures ready for the file, and what a player needs before the first.
fn pictures(packets: &[String]) -> Result<(Vec<Vec<u8>>, Vec<u8>)> {
    let mut header = None;
    let pictures = packets
        .iter()
        .map(|packet| {
            let (picture, found) = unpack(&BASE64.decode(packet).map_err(failed)?);
            header = header.take().or(found);
            Ok(picture)
        })
        .collect::<Result<_>>()?;
    Ok((
        pictures,
        header.ok_or_else(|| failed("no sequence header"))?,
    ))
}

/// The file, in base64. The page encodes AV1 at level 4.0, in 4:2:0 and over
/// the whole range.
pub fn avif(video: &Video) -> Result<String> {
    let (colour, colour_header) = pictures(&video.colour)?;
    let (cover, cover_header) = pictures(&video.cover)?;
    if colour.len() != cover.len() {
        return Err(failed("the two videos differ in length"));
    }
    let samples: Vec<AnimFrame> = colour
        .iter()
        .zip(&cover)
        .zip(timing(colour.len(), video.seconds, 1000.0))
        .enumerate()
        .map(|(i, ((picture, cover), (_, long)))| {
            AnimFrame::new(picture, long)
                .with_alpha(cover)
                .with_sync(i == 0)
        })
        .collect();
    let mut config = Av1CBox::default();
    config.seq_level_idx_0 = 8;
    let file = AnimatedImage::new()
        .set_timescale(1000)
        .set_repetition_count(RepetitionCount::Infinite)
        // sRGB, through BT.601.
        .set_color_description(1, 13, 6, true)
        .set_color_config(config)
        .set_alpha_config(config)
        .try_serialize(
            video.size,
            video.size,
            &samples,
            &colour_header,
            Some(&cover_header),
        )
        .map_err(failed)?;
    Ok(BASE64.encode(file))
}

/// A packet without its marks between pictures, which a file has no use for,
/// and the video's header if it is in it.
fn unpack(data: &[u8]) -> (Vec<u8>, Option<Vec<u8>>) {
    const SEQUENCE_HEADER: u8 = 1;
    const TEMPORAL_DELIMITER: u8 = 2;
    let (mut picture, mut header, mut at) = (Vec::new(), None, 0);
    while at < data.len() {
        let start = at;
        let (kind, extended, sized) = (data[at] >> 3 & 15, data[at] & 4 != 0, data[at] & 2 != 0);
        at += 1 + usize::from(extended);
        let mut size = data.len().saturating_sub(at);
        if sized {
            size = 0;
            for i in 0..8 {
                let Some(byte) = data.get(at) else { break };
                at += 1;
                size |= usize::from(byte & 127) << (i * 7);
                if byte & 128 == 0 {
                    break;
                }
            }
        }
        at = (at + size).min(data.len());
        let unit = &data[start..at];
        if kind == SEQUENCE_HEADER {
            header = Some(unit.to_vec());
        }
        if kind != TEMPORAL_DELIMITER {
            picture.extend_from_slice(unit);
        }
    }
    (picture, header)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_packet_loses_its_mark_and_gives_its_header() {
        // Delimiter, sequence header of two bytes, a frame of 130.
        let mut packet = vec![0x12, 0, 0x0A, 2, 7, 8, 0x32, 0x82, 0x01];
        packet.extend([9; 130]);
        let (picture, header) = unpack(&packet);
        assert_eq!(header.as_deref(), Some(&[0x0A, 2, 7, 8][..]));
        assert_eq!(picture, packet[2..]);
    }

    #[test]
    fn two_videos_make_a_file() {
        let packet = |frame: u8| BASE64.encode([0x12, 0, 0x0A, 2, 7, 8, 0x32, 1, frame]);
        let mut video = Video {
            size: 64,
            seconds: 0.5,
            colour: vec![packet(1), packet(2)],
            cover: vec![packet(3), packet(4)],
        };
        let file = BASE64.decode(avif(&video).unwrap()).unwrap();
        assert_eq!(&file[4..12], b"ftypavis");
        video.cover.pop();
        assert!(avif(&video).is_err());
    }
}
