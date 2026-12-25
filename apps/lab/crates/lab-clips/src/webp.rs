use webp_animation::{
    AnimParams, Encoder, EncoderOptions, EncodingConfig, EncodingType, LossyEncodingConfig,
};

use crate::{Error, Frames, Result};

pub(crate) fn encode(frames: &Frames, quality: f32) -> Result<Vec<u8>> {
    let failed = |e: webp_animation::Error| Error::Encoder("WebP", e.to_string());
    let options = EncoderOptions {
        anim_params: AnimParams { loop_count: 0 },
        encoding_config: Some(EncodingConfig {
            encoding_type: EncodingType::Lossy(LossyEncodingConfig {
                // The outline must not fray when the rest gets coarse.
                alpha_quality: 60 + (quality * 0.4) as usize,
                ..Default::default()
            }),
            quality,
            method: 4,
        }),
        ..Default::default()
    };
    let mut encoder =
        Encoder::new_with_options((frames.width, frames.height), options).map_err(failed)?;
    let times = frames.timing(1000.0);
    for (pixels, (at, _)) in frames.pixels.iter().zip(&times) {
        encoder.add_frame(pixels, *at as i32).map_err(failed)?;
    }
    let end = times.last().map_or(0, |(at, long)| at + long);
    Ok(encoder.finalize(end as i32).map_err(failed)?.to_vec())
}
