//! Synchronous codec for a single shared upstream. Run on its dedicated worker.
//! No runtime FFmpeg installation is required. GPU access is lazy and fallible.
use anyhow::Result;

pub(crate) struct Transcoder {
    #[cfg(stream_kit_nvcodec)]
    raw: std::ptr::NonNull<std::ffi::c_void>,
    #[cfg(not(stream_kit_nvcodec))]
    unavailable: std::convert::Infallible,
}

#[cfg(not(stream_kit_nvcodec))]
impl Transcoder {
    pub(crate) fn new() -> Result<Self> {
        anyhow::bail!("gateway built without the NVDEC/NVENC codec SDK")
    }

    pub(crate) fn decode(&mut self, _: &[u8]) -> Result<bool> {
        match self.unavailable {}
    }

    pub(crate) fn encode(&mut self, _: u8, _: u32, _: u32, _: u32, _: bool) -> Result<Vec<u8>> {
        match self.unavailable {}
    }

    pub(crate) fn release(&mut self, _: u8) {
        match self.unavailable {}
    }
}

#[cfg(stream_kit_nvcodec)]
mod native {
    use super::*;
    use anyhow::{Context, ensure};
    use std::{ffi::c_void, ptr, slice};

    unsafe extern "C" {
        fn sk_codec_new(out: *mut *mut c_void) -> i32;
        fn sk_codec_free(codec: *mut c_void);
        fn sk_codec_release(codec: *mut c_void, tier: u32);
        fn sk_codec_decode(codec: *mut c_void, input: *const u8, bytes: usize) -> i32;
        fn sk_codec_encode(
            codec: *mut c_void,
            tier: u32,
            kbps: u32,
            max_height: u32,
            fps: u32,
            idr: i32,
            data: *mut *const u8,
        ) -> i32;
    }

    impl Transcoder {
        pub(crate) fn new() -> Result<Self> {
            let mut raw = ptr::null_mut();
            // SAFETY: native code transfers one owned context only on success.
            let rc = unsafe { sk_codec_new(&mut raw) };
            ensure!(rc == 0, "NVDEC initialization failed ({rc})");
            Ok(Self {
                raw: ptr::NonNull::new(raw).context("missing NVDEC context")?,
            })
        }

        /// Submit a complete H.264 Annex B access unit. A false result means
        /// no frame is available. A decode error requires a fresh decoder/IDR.
        pub(crate) fn decode(&mut self, annex_b: &[u8]) -> Result<bool> {
            // SAFETY: input is copied into a padded FFmpeg packet during this call.
            let rc = unsafe { sk_codec_decode(self.raw.as_ptr(), annex_b.as_ptr(), annex_b.len()) };
            ensure!(rc >= 0, "NVDEC H.264 decode failed ({rc})");
            Ok(rc == 1)
        }

        pub(crate) fn encode(
            &mut self,
            tier: u8,
            kbps: u32,
            max_height: u32,
            fps: u32,
            force_idr: bool,
        ) -> Result<Vec<u8>> {
            let mut data = ptr::null();
            // SAFETY: exclusive context access. Native code validates all bounds
            // and retains its output packet until the next encode or drop.
            let bytes = unsafe {
                sk_codec_encode(
                    self.raw.as_ptr(),
                    tier.into(),
                    kbps,
                    max_height,
                    fps,
                    force_idr.into(),
                    &mut data,
                )
            };
            ensure!(
                bytes > 0 && !data.is_null(),
                "NVENC tier {tier} failed ({bytes})"
            );
            // SAFETY: bytes is the positive AVPacket size, copied before returning.
            Ok(unsafe { slice::from_raw_parts(data, bytes as usize) }.to_vec())
        }

        pub(crate) fn release(&mut self, tier: u8) {
            // SAFETY: release is idempotent and validates the tier index.
            unsafe { sk_codec_release(self.raw.as_ptr(), tier.into()) };
        }
    }

    impl Drop for Transcoder {
        fn drop(&mut self) {
            // SAFETY: the sole owner is being destroyed.
            unsafe { sk_codec_free(self.raw.as_ptr()) };
        }
    }
}
