use jxl_encoder::{AnimationFrame, AnimationParams, LossyConfig, PixelLayout};

use rayon::prelude::*;

use crate::{Error, Frames, Result, filled};

pub(crate) fn encode(frames: &Frames, quality: f32) -> Result<Vec<u8>> {
    let clip = AnimationParams {
        tps_numerator: 1000,
        tps_denominator: 1,
        num_loops: 0,
        ..Default::default()
    };
    let times = frames.timing(1000.0);
    let (width, height) = (frames.width as usize, frames.height as usize);
    let whole: Vec<_> = frames
        .pixels
        .par_iter()
        .map(|p| filled(p, width, height))
        .collect();
    let pictures: Vec<_> = whole
        .iter()
        .zip(times)
        .map(|(pixels, (_, long))| AnimationFrame::new(pixels, long))
        .collect();
    // 1 can hardly be told from the original, 15 is the coarsest.
    LossyConfig::new(0.5 + (100.0 - quality) * 0.09)
        .with_effort(4)
        .encode_animation(
            frames.width,
            frames.height,
            PixelLayout::Rgba8,
            &clip,
            &pictures,
        )
        .map_err(|e| Error::Encoder("JPEG XL", e.to_string()))
}
