//! Opening and reading emulator screenshot streams without queuing stale frames.

use crate::pb::{self, image_format::ImgFormat};
use crate::{Emu, device, evict, lock, words};
use std::pin::Pin;
use std::sync::Arc;
use std::task::Poll;
use std::time::Duration;
use tokio_stream::Stream;

/// Effective longest side requested from the emulator: capped to the view's own size, or half when unset.
pub(crate) fn capped_side(e: &Emu, shown: u32) -> u32 {
    let size = *lock(&e.view);
    let full = size.0.max(size.1) as u32;
    if shown > 0 { shown.min(full) } else { full / 2 }
}

pub(crate) async fn stream(
    e: &Emu,
    format: ImgFormat,
    shown: u32,
) -> Result<tonic::Streaming<pb::Image>, String> {
    // A square box: the emulator fits the screen in it, so turned it's as sharp as upright. No more
    // than the views show (D127), up to the screen's own size for Pixel accurate; half with none said.
    let side = capped_side(e, shown);
    let format = pb::ImageFormat {
        format: format as i32,
        width: side,
        height: side,
        ..Default::default()
    };
    let got = tokio::time::timeout(
        Duration::from_secs(10),
        e.client.clone().stream_screenshot(format),
    )
    .await
    .map_err(|_| {
        evict(e);
        "The emulator's gRPC timed out opening a stream.".to_string()
    })?;
    match got {
        Ok(frames) => Ok(frames.into_inner()),
        Err(status) => {
            evict(e);
            Err(words(status))
        }
    }
}

/// Awaits the next frame, then drains any newer frames already buffered in the gRPC receive window
/// so encoding or surface upload never falls behind on stale frames.
pub(crate) async fn next_frame(
    frames: &mut tonic::Streaming<pb::Image>,
) -> Result<Option<pb::Image>, tonic::Status> {
    let Some(mut latest) = frames.message().await? else {
        return Ok(None);
    };
    loop {
        let ready = std::future::poll_fn(|cx| match Pin::new(&mut *frames).poll_next(cx) {
            Poll::Ready(item) => Poll::Ready(Some(item)),
            Poll::Pending => Poll::Ready(None),
        })
        .await;
        match ready {
            Some(Some(Ok(newer))) => latest = newer,
            Some(Some(Err(status))) => return Err(status),
            Some(None) => return Ok(None),
            None => return Ok(Some(latest)),
        }
    }
}

/// Whether `bytes` is a complete RGB888 frame for `w`×`h`.
pub(crate) fn valid_rgb(w: u32, h: u32, bytes: &[u8]) -> bool {
    w > 0
        && h > 0
        && bytes.len().is_multiple_of(3)
        && u64::from(w) * u64::from(h) == (bytes.len() / 3) as u64
}

// A fold can change the picture's shape outside Brigadier. Read the fold's visible size again in the background.
pub(crate) fn update_view(e: &Arc<Emu>, (w, h, rot): (u32, u32, i32)) {
    let (w, h) = if rot % 2 == 1 { (h, w) } else { (w, h) };
    let (w, h, view) = (w as f64, h as f64, *lock(&e.view));
    if (w * view.1 - h * view.0).abs() > 0.02 * w * view.1 {
        let emu = e.clone();
        tokio::spawn(async move {
            let _ = device::resize(&emu).await;
        });
    }
}
