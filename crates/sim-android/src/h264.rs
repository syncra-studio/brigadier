//! macOS: the emulator's raw RGB888 frames encoded to H.264 by VideoToolbox with the iOS helper's settings
//! (app/main/simulator/screen.swift `rebuild()`), written as its `ev: frame` lines, so the page decodes both alike
//! (D27, D40).

use base64::Engine;
use objc2_core_foundation::{CFBoolean, CFDictionary, CFNumber, CFRetained, CFString, CFType};
use objc2_core_media::{
    CMSampleBuffer, CMTime, CMVideoFormatDescriptionGetH264ParameterSetAtIndex, kCMTimeInvalid,
    kCMVideoCodecType_H264,
};
use objc2_core_video::{
    CVPixelBuffer, CVPixelBufferGetBaseAddress, CVPixelBufferGetBytesPerRow,
    CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags, CVPixelBufferPool,
    CVPixelBufferUnlockBaseAddress, kCVPixelBufferHeightKey, kCVPixelBufferIOSurfacePropertiesKey,
    kCVPixelBufferPixelFormatTypeKey, kCVPixelBufferWidthKey, kCVPixelFormatType_32BGRA,
};
use objc2_video_toolbox::{
    VTCompressionSession, VTEncodeInfoFlags, VTSessionSetProperty,
    kVTCompressionPropertyKey_AllowFrameReordering, kVTCompressionPropertyKey_AverageBitRate,
    kVTCompressionPropertyKey_ExpectedFrameRate, kVTCompressionPropertyKey_MaxKeyFrameInterval,
    kVTCompressionPropertyKey_ProfileLevel, kVTCompressionPropertyKey_RealTime,
    kVTEncodeFrameOptionKey_ForceKeyFrame, kVTProfileLevel_H264_High_AutoLevel,
    kVTVideoEncoderSpecification_EnableLowLatencyRateControl,
};
use serde_json::json;
use std::ffi::c_void;
use std::ptr::{NonNull, null_mut};

unsafe extern "C" {
    fn android_rgb_to_bgra(
        rgb: *const u8,
        length: usize,
        bgra: *mut u8,
        width: usize,
        height: usize,
        stride: usize,
    ) -> bool;
}

/// What the output callback writes a frame as.
struct Sink {
    watch: String,
    size: (u32, u32),
    /// A frame VideoToolbox took and then failed: the view goes to PNG.
    failed: std::sync::atomic::AtomicBool,
}

pub struct Encoder {
    session: CFRetained<VTCompressionSession>,
    pool: CFRetained<CVPixelBufferPool>,
    sink: *mut Sink,
    pub size: (u32, u32),
    count: i64,
}

// The session is VideoToolbox's to synchronise; the stream's task owns this alone.
unsafe impl Send for Encoder {}

fn dict(pairs: &[(&CFString, &CFType)]) -> CFRetained<CFDictionary> {
    let (k, v): (Vec<&CFString>, Vec<&CFType>) = pairs.iter().copied().unzip();
    // SAFETY: the same dictionary, its key and value types forgotten.
    unsafe { CFRetained::cast_unchecked(CFDictionary::<CFString, CFType>::from_slices(&k, &v)) }
}

/// Always on the Mac.
pub fn wanted() -> bool {
    true
}

impl Encoder {
    pub fn new(watch: &str, w: u32, h: u32) -> Option<Self> {
        let num = |n: i64| CFNumber::new_i64(n);
        let (format, width, height) = (
            num(kCVPixelFormatType_32BGRA as i64),
            num(w.into()),
            num(h.into()),
        );
        let surface = dict(&[]);
        let attrs = unsafe {
            dict(&[
                (kCVPixelBufferPixelFormatTypeKey, &format),
                (kCVPixelBufferWidthKey, &width),
                (kCVPixelBufferHeightKey, &height),
                (kCVPixelBufferIOSurfacePropertiesKey, &surface),
            ])
        };
        let yes = CFBoolean::new(true);
        let spec = unsafe {
            dict(&[(
                kVTVideoEncoderSpecification_EnableLowLatencyRateControl,
                yes,
            )])
        };
        let sink = Box::into_raw(Box::new(Sink {
            watch: watch.into(),
            size: (w, h),
            failed: false.into(),
        }));
        let mut made: *mut VTCompressionSession = null_mut();
        for s in [Some(&*spec), None] {
            unsafe {
                VTCompressionSession::create(
                    None,
                    w as i32,
                    h as i32,
                    kCMVideoCodecType_H264,
                    s,
                    Some(&attrs),
                    None,
                    Some(output),
                    sink.cast(),
                    NonNull::from(&mut made),
                )
            };
            if !made.is_null() {
                break;
            }
        }
        let Some(session) = NonNull::new(made).map(|s| unsafe { CFRetained::from_raw(s) }) else {
            drop(unsafe { Box::from_raw(sink) });
            return None;
        };
        // serve-sim's numbers: 0.1 bit a pixel at 60 fps, 6–30 Mbps.
        let rate = num(((w * h) as f64 * 60.0 * 0.1).clamp(6e6, 30e6) as i64);
        let (sixty, every) = (num(60), num(300));
        let no = CFBoolean::new(false);
        unsafe {
            let props: [(&CFString, &CFType); 6] = [
                (kVTCompressionPropertyKey_RealTime, yes),
                (
                    kVTCompressionPropertyKey_ProfileLevel,
                    kVTProfileLevel_H264_High_AutoLevel,
                ),
                (kVTCompressionPropertyKey_AllowFrameReordering, no),
                (kVTCompressionPropertyKey_AverageBitRate, &rate),
                (kVTCompressionPropertyKey_ExpectedFrameRate, &sixty),
                (kVTCompressionPropertyKey_MaxKeyFrameInterval, &every),
            ];
            for (k, v) in props {
                VTSessionSetProperty(&session, k, Some(v));
            }
            session.prepare_to_encode_frames();
        }
        let enc = |pool| Encoder {
            session: session.clone(),
            pool,
            sink,
            size: (w, h),
            count: 0,
        };
        match unsafe { session.pixel_buffer_pool() } {
            Some(pool) => Some(enc(pool)),
            None => {
                unsafe { session.invalidate() };
                drop(unsafe { Box::from_raw(sink) });
                None
            }
        }
    }

    /// One `w*h*3` RGB888 frame; false when VideoToolbox refused it. `rot` goes out with it.
    pub fn encode(&mut self, rgb: &[u8], rot: i32, key: bool) -> bool {
        let (w, h) = (self.size.0 as usize, self.size.1 as usize);
        let failed = unsafe { &(*self.sink).failed };
        if rgb.len() != w * h * 3 || failed.load(std::sync::atomic::Ordering::Relaxed) {
            return false;
        }
        let mut raw: *mut CVPixelBuffer = null_mut();
        unsafe {
            CVPixelBufferPool::create_pixel_buffer(None, &self.pool, NonNull::from(&mut raw))
        };
        let Some(buffer) = NonNull::new(raw).map(|b| unsafe { CFRetained::from_raw(b) }) else {
            return false;
        };
        unsafe {
            if CVPixelBufferLockBaseAddress(&buffer, CVPixelBufferLockFlags(0)) != 0 {
                return false;
            }
            let (base, stride) = (
                CVPixelBufferGetBaseAddress(&buffer).cast::<u8>(),
                CVPixelBufferGetBytesPerRow(&buffer),
            );
            let copied = android_rgb_to_bgra(rgb.as_ptr(), rgb.len(), base, w, h, stride);
            CVPixelBufferUnlockBaseAddress(&buffer, CVPixelBufferLockFlags(0));
            if !copied {
                return false;
            }
        }
        let force =
            unsafe { dict(&[(kVTEncodeFrameOptionKey_ForceKeyFrame, CFBoolean::new(true))]) };
        let props = (key || self.count == 0).then_some(&*force);
        self.count += 1;
        let status = unsafe {
            self.session.encode_frame(
                &buffer,
                CMTime::new(self.count, 60),
                kCMTimeInvalid,
                props,
                rot as usize as *mut c_void,
                null_mut(),
            )
        };
        status == 0
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        // Complete in-flight async encode callbacks before invalidating and freeing `sink`.
        unsafe {
            self.session.complete_frames(kCMTimeInvalid);
            self.session.invalidate();
            drop(Box::from_raw(self.sink));
        }
    }
}

unsafe extern "C-unwind" fn output(
    sink: *mut c_void,
    rot: *mut c_void,
    status: i32,
    _: VTEncodeInfoFlags,
    sample: *mut CMSampleBuffer,
) {
    let sink = unsafe { &*sink.cast::<Sink>() };
    let Some((data, key)) = (status == 0 && !sample.is_null())
        .then(|| unsafe { annex_b(&*sample) })
        .flatten()
    else {
        sink.failed
            .store(true, std::sync::atomic::Ordering::Relaxed);
        return eprintln!("frames {}: encode failed {status}", sink.watch);
    };
    crate::line(
        &json!({"ev": "frame", "watch": sink.watch, "codec": "h264", "key": key,
        "w": sink.size.0, "h": sink.size.1, "rot": rot as usize,
        "data": base64::engine::general_purpose::STANDARD.encode(&data)}),
    );
}

/// The sample's NAL units with start codes, the SPS and PPS first on a key frame (screen.swift `annexB`).
unsafe fn annex_b(sample: &CMSampleBuffer) -> Option<(Vec<u8>, bool)> {
    let block = unsafe { sample.data_buffer() }?;
    let (mut here, mut total, mut bytes) = (0, 0, null_mut());
    if unsafe { block.data_pointer(0, &mut here, &mut total, &mut bytes) } != 0 || bytes.is_null() {
        return None;
    }
    let copied;
    let avcc = if here == total {
        unsafe { std::slice::from_raw_parts(bytes.cast::<u8>(), total) }
    } else {
        let mut buf = vec![0u8; total];
        if unsafe { block.copy_data_bytes(0, total, NonNull::new(buf.as_mut_ptr().cast())?) } != 0 {
            return None;
        }
        copied = buf;
        &copied
    };
    // VideoToolbox writes AVCC: each NAL unit after its 4-byte big-endian length.
    let mut nals = vec![];
    let mut at = 0;
    while at + 4 <= avcc.len() {
        let len = u32::from_be_bytes(avcc[at..at + 4].try_into().ok()?) as usize;
        nals.push(avcc.get(at + 4..at + 4 + len)?);
        at += 4 + len;
    }
    let key = nals
        .iter()
        .any(|n| n.first().is_some_and(|b| b & 0x1f == 5));
    let mut out = vec![];
    let start = [0, 0, 0, 1];
    if key {
        let format = unsafe { sample.format_description() }?;
        let mut n = 0;
        unsafe {
            CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                &format,
                0,
                null_mut(),
                null_mut(),
                &mut n,
                null_mut(),
            )
        };
        for i in 0..n {
            let (mut p, mut len) = (std::ptr::null(), 0);
            if unsafe {
                CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                    &format,
                    i,
                    &mut p,
                    &mut len,
                    null_mut(),
                    null_mut(),
                )
            } != 0
                || p.is_null()
            {
                return None;
            }
            out.extend_from_slice(&start);
            out.extend_from_slice(unsafe { std::slice::from_raw_parts(p, len) });
        }
    }
    for n in nals {
        out.extend_from_slice(&start);
        out.extend_from_slice(n);
    }
    Some((out, key))
}
