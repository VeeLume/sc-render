//! Moving pictures out of a page's frames, in the formats a page cannot write
//! itself, and AVIF around the pictures it can. A clip is encoded over and over until it is small enough for an app,
//! so [`encode`] keeps nothing: the page asks with other settings.

mod avif;
mod desk;
mod jxl;
mod palette;
mod webp;

pub use avif::{Video, avif};
pub use desk::Desk;

use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("there are no frames")]
    NoFrames,
    #[error("the frames are not all {0} x {1}")]
    Size(u32, u32),
    #[error("frame {0} cannot be read: {1}")]
    Frame(usize, String),
    #[error("{0}: {1}")]
    Encoder(&'static str, String),
}

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Webp,
    Gif,
    Apng,
    Jxl,
}

/// The pictures of a clip that plays over and over.
pub struct Frames {
    pub width: u32,
    pub height: u32,
    /// How long all of them show, each as long as the others.
    pub seconds: f64,
    /// RGBA8, not premultiplied.
    pub pixels: Vec<Vec<u8>>,
}

impl Frames {
    /// From PNG files in base64, as a canvas gives them.
    pub fn from_png(files: &[String], seconds: f64) -> Result<Self> {
        let read = files
            .par_iter()
            .enumerate()
            .map(|(i, file)| read_png(file).map_err(|e| Error::Frame(i, e)))
            .collect::<Result<Vec<_>>>()?;
        let (width, height, _) = *read.first().ok_or(Error::NoFrames)?;
        if read.iter().any(|(w, h, _)| (*w, *h) != (width, height)) {
            return Err(Error::Size(width, height));
        }
        Ok(Self {
            width,
            height,
            seconds,
            pixels: read.into_iter().map(|(.., p)| p).collect(),
        })
    }

    fn timing(&self, per_second: f64) -> Vec<(u32, u32)> {
        timing(self.pixels.len(), self.seconds, per_second)
    }
}

/// When each of `count` frames starts and how long it shows, in whole units of
/// which a second has `per_second`; what rounding takes from one, the next gets.
fn timing(count: usize, seconds: f64, per_second: f64) -> Vec<(u32, u32)> {
    let at = |i: usize| (seconds * per_second * i as f64 / count as f64).round() as u32;
    (0..count)
        .map(|i| (at(i), (at(i + 1) - at(i)).max(1)))
        .collect()
}

fn read_png(file: &str) -> std::result::Result<(u32, u32, Vec<u8>), String> {
    let bytes = BASE64.decode(file).map_err(|e| e.to_string())?;
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::ALPHA);
    let mut reader = decoder.read_info().map_err(|e| e.to_string())?;
    let mut pixels = vec![0; reader.output_buffer_size().ok_or("too large")?];
    let info = reader.next_frame(&mut pixels).map_err(|e| e.to_string())?;
    if info.color_type != png::ColorType::Rgba || info.bit_depth != png::BitDepth::Eight {
        return Err(format!("{:?} {:?}", info.color_type, info.bit_depth));
    }
    Ok((info.width, info.height, pixels))
}

/// The picture with the colours of its figure carried on where nothing is.
/// Colour and cover are packed apart, and the black that a canvas leaves there
/// would shine through at the edge.
fn filled(pixels: &[u8], width: usize, height: usize) -> Vec<u8> {
    const BLOCK: usize = 16;
    let mut out = pixels.to_vec();
    let mut last = [128u8; 3];
    for (top, left) in (0..height)
        .step_by(BLOCK)
        .flat_map(|y| (0..width).step_by(BLOCK).map(move |x| (y, x)))
    {
        let block = || {
            (top..(top + BLOCK).min(height)).flat_map(move |y| {
                (left..(left + BLOCK).min(width)).map(move |x| (y * width + x) * 4)
            })
        };
        let (mut sum, mut weight) = ([0u32; 3], 0u32);
        for at in block() {
            let a = u32::from(pixels[at + 3]);
            weight += a;
            for c in 0..3 {
                sum[c] += u32::from(pixels[at + c]) * a;
            }
        }
        if weight > 0 {
            last = sum.map(|s| (s / weight) as u8);
        }
        for at in block() {
            if pixels[at + 3] == 0 {
                out[at..at + 3].copy_from_slice(&last);
            }
        }
    }
    out
}

/// The clip as a file. `quality` goes from 0 (small) to 100 (good), as far as
/// the format has one.
pub fn encode(frames: &Frames, format: Format, quality: f32) -> Result<Vec<u8>> {
    if frames.pixels.is_empty() {
        return Err(Error::NoFrames);
    }
    let quality = quality.clamp(0.0, 100.0);
    match format {
        Format::Webp => webp::encode(frames, quality),
        Format::Gif => palette::gif(frames, quality),
        Format::Apng => palette::apng(frames, quality),
        Format::Jxl => jxl::encode(frames, quality),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A soft-edged disc that goes round on nothing.
    fn disc(count: usize) -> Frames {
        let size = 64u32;
        let picture = |i: usize| {
            let turn = i as f32 / count as f32 * std::f32::consts::TAU;
            let (cx, cy) = (32.0 + 14.0 * turn.cos(), 32.0 + 14.0 * turn.sin());
            let mut out = Vec::new();
            for y in 0..size {
                for x in 0..size {
                    let d = (x as f32 - cx).hypot(y as f32 - cy);
                    let a = ((14.0 - d) / 4.0).clamp(0.0, 1.0);
                    out.extend([200, (x * 4) as u8, (y * 4) as u8, (a * 255.0) as u8]);
                }
            }
            out
        };
        Frames {
            width: size,
            height: size,
            seconds: 1.0,
            pixels: (0..count).map(picture).collect(),
        }
    }

    #[test]
    fn every_format_is_written_and_smaller_at_a_lower_quality() {
        let frames = disc(10);
        let starts: [(Format, &[u8], usize); 4] = [
            (Format::Webp, b"WEBPVP8X", 8),
            (Format::Gif, b"GIF89a", 0),
            (Format::Apng, b"\x89PNG", 0),
            (Format::Jxl, &[0xFF, 0x0A], 0),
        ];
        for (format, start, at) in starts {
            let good = encode(&frames, format, 90.0).unwrap();
            let small = encode(&frames, format, 10.0).unwrap();
            assert!(good[at..].starts_with(start), "{format:?}");
            assert!(small.len() < good.len(), "{format:?}");
        }
    }

    #[test]
    fn a_webp_keeps_its_frames_time_and_transparency() {
        let file = encode(&disc(12), Format::Webp, 80.0).unwrap();
        let read = webp_animation::Decoder::new(&file).unwrap();
        let frames: Vec<_> = read.into_iter().collect();
        assert_eq!(frames.len(), 12);
        assert_eq!(frames[11].timestamp(), 1000);
        assert_eq!(frames[0].data()[3], 0);
    }

    #[test]
    fn an_apng_goes_round_forever_and_keeps_soft_edges() {
        let file = encode(&disc(8), Format::Apng, 60.0).unwrap();
        let reader = png::Decoder::new(std::io::Cursor::new(file))
            .read_info()
            .unwrap();
        let info = reader.info();
        let control = info.animation_control.unwrap();
        assert_eq!((control.num_frames, control.num_plays), (8, 0));
        let alpha = info.trns.as_ref().unwrap();
        assert!(alpha.contains(&0) && alpha.iter().any(|a| (1..255).contains(a)));
    }

    #[test]
    fn nothing_takes_the_colour_of_what_is_near() {
        // Two pixels of a figure at the left, then nothing.
        let mut pixels = vec![0; 32 * 4];
        pixels[..8].copy_from_slice(&[200, 100, 50, 255, 100, 100, 50, 255]);
        let out = filled(&pixels, 32, 1);
        assert_eq!(out[..8], pixels[..8]);
        assert_eq!(out[8..12], [150, 100, 50, 0]);
        assert_eq!(out[31 * 4..], [150, 100, 50, 0]);
    }

    #[test]
    fn rounded_times_add_up() {
        let times = disc(30).timing(100.0);
        assert_eq!(times.iter().map(|t| t.1).sum::<u32>(), 100);
        assert!(times.iter().all(|t| (3..=4).contains(&t.1)));
    }

    #[test]
    fn frames_come_as_png() {
        let frames = disc(2);
        let as_png = |pixels: &Vec<u8>| {
            let mut out = Vec::new();
            let mut e = png::Encoder::new(&mut out, 64, 64);
            e.set_color(png::ColorType::Rgba);
            e.write_header().unwrap().write_image_data(pixels).unwrap();
            BASE64.encode(out)
        };
        let files: Vec<String> = frames.pixels.iter().map(as_png).collect();
        let read = Frames::from_png(&files, 1.0).unwrap();
        assert_eq!(read.pixels, frames.pixels);
        assert!(matches!(Frames::from_png(&[], 1.0), Err(Error::NoFrames)));
        let broken = Frames::from_png(&["x".into()], 1.0);
        assert!(matches!(broken, Err(Error::Frame(0, _))));
    }
}
