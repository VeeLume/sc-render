//! GIF and APNG: one palette for the whole clip, so that colours do not
//! flicker, and each frame only where something is.

use std::borrow::Cow;

use libimgquant::{Attributes, Histogram, RGBA};
use rayon::prelude::*;

use crate::{Error, Frames, Result};

/// Frames the palette is made from; more of them hardly change it.
const SEEN: usize = 24;

struct Indexed {
    palette: Vec<RGBA>,
    /// One index per pixel, frame after frame.
    frames: Vec<Vec<u8>>,
}

fn colours(quality: f32) -> u32 {
    // 8 at the lowest, 256 from 80 up.
    2f32.powf(3.0 + (quality / 80.0).min(1.0) * 5.0) as u32
}

/// `solid`: a pixel is there or it is not, as GIF has it.
fn index(frames: &Frames, quality: f32, solid: bool) -> Result<Indexed> {
    let failed = |e: libimgquant::Error| Error::Encoder("palette", e.to_string());
    let (width, height) = (frames.width as usize, frames.height as usize);
    let picture = |attr: &Attributes, pixels: &[u8]| {
        let rgba = pixels.as_chunks::<4>().0.iter().map(|p| {
            let a = match p[3] {
                a if !solid => a,
                0..=127 => 0,
                _ => 255,
            };
            // What is not seen must not cost a colour.
            if a == 0 {
                RGBA::new(0, 0, 0, 0)
            } else {
                RGBA::new(p[0], p[1], p[2], a)
            }
        });
        attr.new_image(rgba.collect::<Vec<_>>(), width, height, 0.0)
    };
    let mut attr = libimgquant::new();
    attr.set_speed(5).map_err(failed)?;
    attr.set_max_colors(colours(quality)).map_err(failed)?;
    let mut seen = Histogram::new(&attr);
    let every = frames.pixels.len().div_ceil(SEEN);
    for pixels in frames.pixels.iter().step_by(every) {
        let mut image = picture(&attr, pixels).map_err(failed)?;
        seen.add_image(&attr, &mut image).map_err(failed)?;
    }
    // The empty background has to stay exactly that.
    seen.add_fixed_color(RGBA::new(0, 0, 0, 0), 0.0)
        .map_err(failed)?;
    let mut found = seen.quantize(&attr).map_err(failed)?;
    // Dots smooth a gradient, but change from frame to frame, which costs bytes.
    found.set_dithering_level(quality / 100.0).map_err(failed)?;
    let palette = found.palette_vec();
    let nearest = |p: &RGBA| {
        let off = |a: u8, b: u8| (i32::from(a) - i32::from(b)).pow(2);
        let far = |q: &RGBA| off(p.r, q.r) + off(p.g, q.g) + off(p.b, q.b) + 4 * off(p.a, q.a);
        (0..palette.len())
            .min_by_key(|i| far(&palette[*i]))
            .unwrap_or(0) as u8
    };
    let frames = frames
        .pixels
        .iter()
        .map(|pixels| {
            let mut image = picture(&attr, pixels).map_err(failed)?;
            let (own, mut indices) = found.remapped(&mut image).map_err(failed)?;
            // Should it have moved a colour for this frame, take the clip's own again.
            if own != palette {
                let to: Vec<u8> = own.iter().map(nearest).collect();
                indices.iter_mut().for_each(|i| *i = to[*i as usize]);
            }
            Ok(indices)
        })
        .collect::<Result<_>>()?;
    Ok(Indexed { palette, frames })
}

/// The rectangle that holds every pixel for which `is` holds: x, y, width, height.
fn bounds(width: usize, height: usize, is: impl Fn(usize) -> bool) -> Option<[usize; 4]> {
    let row = |y: &usize| (0..width).any(|x| is(y * width + x));
    let top = (0..height).find(row)?;
    let bottom = (0..height).rfind(row)?;
    let column = |x: &usize| (top..=bottom).any(|y| is(y * width + x));
    let left = (0..width).find(column)?;
    let right = (0..width).rfind(column)?;
    Some([left, top, right - left + 1, bottom - top + 1])
}

/// A rectangle out of a picture of `width` pixels, each of `size` bytes.
fn cut(pixels: &[u8], width: usize, [x, y, w, h]: [usize; 4], size: usize) -> Vec<u8> {
    (y..y + h)
        .flat_map(|row| &pixels[(row * width + x) * size..][..w * size])
        .copied()
        .collect()
}

pub(crate) fn gif(frames: &Frames, quality: f32) -> Result<Vec<u8>> {
    let failed = |e: gif::EncodingError| Error::Encoder("GIF", e.to_string());
    let found = index(frames, quality, true)?;
    let clear = found.palette.iter().position(|c| c.a == 0);
    let colours: Vec<u8> = found.palette.iter().flat_map(|c| [c.r, c.g, c.b]).collect();
    let (width, height) = (frames.width as usize, frames.height as usize);
    let pictures: Vec<gif::Frame> = found
        .frames
        .par_iter()
        .zip(frames.timing(100.0))
        .map(|(indices, (_, delay))| {
            let there = bounds(width, height, |i| Some(usize::from(indices[i])) != clear);
            let [x, y, w, h] = there.unwrap_or([0, 0, 1, 1]);
            let mut frame = gif::Frame {
                delay: delay as u16,
                // Each frame starts on nothing: GIF cannot take a pixel away.
                dispose: gif::DisposalMethod::Background,
                transparent: clear.map(|c| c as u8),
                left: x as u16,
                top: y as u16,
                width: w as u16,
                height: h as u16,
                buffer: Cow::Owned(cut(indices, width, [x, y, w, h], 1)),
                ..Default::default()
            };
            frame.make_lzw_pre_encoded();
            frame
        })
        .collect();
    let (w, h) = (width as u16, height as u16);
    let mut out = gif::Encoder::new(Vec::new(), w, h, &colours).map_err(failed)?;
    out.set_repeat(gif::Repeat::Infinite).map_err(failed)?;
    for picture in &pictures {
        out.write_lzw_pre_encoded_frame(picture).map_err(failed)?;
    }
    out.into_inner().map_err(failed)
}

/// From this quality up every pixel keeps its own colour.
const ALL_COLOURS: f32 = 95.0;

pub(crate) fn apng(frames: &Frames, quality: f32) -> Result<Vec<u8>> {
    if quality >= ALL_COLOURS {
        return write_apng(frames, &frames.pixels, None);
    }
    let found = index(frames, quality, false)?;
    write_apng(frames, &found.frames, Some(&found.palette))
}

fn write_apng(frames: &Frames, pictures: &[Vec<u8>], palette: Option<&[RGBA]>) -> Result<Vec<u8>> {
    let failed = |e: png::EncodingError| Error::Encoder("APNG", e.to_string());
    let mut out = Vec::new();
    let mut png = png::Encoder::new(&mut out, frames.width, frames.height);
    png.set_depth(png::BitDepth::Eight);
    png.set_compression(png::Compression::High);
    png.set_animated(pictures.len() as u32, 0).map_err(failed)?;
    let size = if let Some(palette) = palette {
        png.set_color(png::ColorType::Indexed);
        png.set_filter(png::Filter::NoFilter);
        png.set_palette(
            palette
                .iter()
                .flat_map(|c| [c.r, c.g, c.b])
                .collect::<Vec<_>>(),
        );
        png.set_trns(palette.iter().map(|c| c.a).collect::<Vec<_>>());
        1
    } else {
        png.set_color(png::ColorType::Rgba);
        4
    };
    let mut writer = png.write_header().map_err(failed)?;
    let (width, height) = (frames.width as usize, frames.height as usize);
    for (i, (_, delay)) in frames.timing(1000.0).into_iter().enumerate() {
        let picture = &pictures[i];
        // Only what is not as before, in place of what was there.
        let area = match i.checked_sub(1).map(|before| &pictures[before]) {
            None => [0, 0, width, height],
            Some(before) => {
                let differs = |p: usize| {
                    let at = p * size..(p + 1) * size;
                    picture[at.clone()] != before[at]
                };
                bounds(width, height, differs).unwrap_or([0, 0, 1, 1])
            }
        };
        let [x, y, w, h] = area.map(|v| v as u32);
        writer.set_frame_delay(delay as u16, 1000).map_err(failed)?;
        writer.set_blend_op(png::BlendOp::Source).map_err(failed)?;
        writer
            .set_dispose_op(png::DisposeOp::None)
            .map_err(failed)?;
        if i > 0 {
            writer.set_frame_position(0, 0).map_err(failed)?;
            writer.set_frame_dimension(w, h).map_err(failed)?;
            writer.set_frame_position(x, y).map_err(failed)?;
        }
        let part = cut(picture, width, area, size);
        writer.write_image_data(&part).map_err(failed)?;
    }
    writer.finish().map_err(failed)?;
    Ok(out)
}
