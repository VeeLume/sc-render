use std::sync::{Arc, Mutex};

use base64::{Engine, engine::general_purpose::STANDARD as BASE64};

use crate::{Error, Format, Frames, Result, encode};

/// The frames of the clip being made, between a page handing them over and
/// asking for the file, over and over with other settings.
#[derive(Default)]
pub struct Desk(Mutex<Option<Arc<Frames>>>);

impl Desk {
    /// Puts away the last clip's frames for these, PNG files in base64.
    pub fn put(&self, png: &[String], seconds: f64) -> Result<()> {
        let frames = Frames::from_png(png, seconds)?;
        *self.0.lock().unwrap() = Some(Arc::new(frames));
        Ok(())
    }

    /// The frames as a file, in base64.
    pub fn encode(&self, format: Format, quality: f32) -> Result<String> {
        let frames = self.0.lock().unwrap().clone().ok_or(Error::NoFrames)?;
        Ok(BASE64.encode(encode(&frames, format, quality)?))
    }

    /// They are large: a second at 512 pixels is 30 MB.
    pub fn clear(&self) {
        *self.0.lock().unwrap() = None;
    }
}
