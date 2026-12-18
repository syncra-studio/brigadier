//! Full-size captures over the emulator's own gRPC: a PNG at once and, on the Mac, an MP4 of its live
//! frames written by the hardware encoder (src/record.m). Elsewhere `record` refuses, and the daemon
//! records with adb instead (crates/cli/src/sim/control/record.rs).

use crate::pb::{self, image_format::ImgFormat};
use crate::{Emu, words};
use serde_json::{Value, json};

pub(crate) async fn screenshot(e: &Emu, req: &Value) -> Result<Value, String> {
    let path = req["path"].as_str().ok_or("No path given.")?;
    let f = pb::ImageFormat {
        format: ImgFormat::Png as i32,
        ..Default::default()
    };
    let img = (e.client.clone().get_screenshot(f).await)
        .map_err(words)?
        .into_inner();
    if img.image.is_empty() {
        return Err("The emulator sent no picture.".into());
    }
    std::fs::write(path, &img.image)
        .map_err(|err| format!("Couldn't save the screenshot: {err}"))?;
    Ok(json!({}))
}

#[cfg(not(target_os = "macos"))]
pub(crate) async fn record(_: &Emu, _: &Value) -> Result<Value, String> {
    Err("No helper op `record`.".into())
}

#[cfg(not(target_os = "macos"))]
pub(crate) async fn stop(_: &Value) -> Result<Value, String> {
    Err("No helper op `record`.".into())
}

#[cfg(not(target_os = "macos"))]
pub(crate) async fn finish_all() {}

#[cfg(target_os = "macos")]
pub(crate) use mac::{finish_all, record, stop};

#[cfg(target_os = "macos")]
mod mac {
    use crate::frames::{next_frame, stream, valid_rgb};
    use crate::pb::{self, image_format::ImgFormat};
    use crate::{Emu, lock, words};
    use serde_json::{Value, json};
    use std::collections::HashMap;
    use std::ffi::{CString, c_char, c_void};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    use tokio::sync::oneshot;
    use tokio::task::JoinHandle;

    unsafe extern "C" {
        fn android_rec_open(path: *const c_char, w: u32, h: u32) -> *mut c_void;
        fn android_rec_frame(
            rec: *mut c_void,
            rgb: *const u8,
            len: usize,
            w: u32,
            h: u32,
            at: f64,
        ) -> bool;
        fn android_rec_close(rec: *mut c_void, at: f64) -> bool;
    }

    struct Writer(*mut c_void);
    // Its one recording task alone writes it.
    unsafe impl Send for Writer {}
    unsafe impl Sync for Writer {}

    impl Writer {
        fn push(&self, img: &pb::Image, at: f64) {
            let (w, h) = size(img);
            if valid_rgb(w, h, &img.image) {
                let (rgb, len) = (img.image.as_ptr(), img.image.len());
                unsafe { android_rec_frame(self.0, rgb, len, w, h, at) };
            }
        }

        fn close(self, at: f64) -> bool {
            unsafe { android_rec_close(self.0, at) }
        }
    }

    fn size(img: &pb::Image) -> (u32, u32) {
        img.format.as_ref().map_or((0, 0), |f| (f.width, f.height))
    }

    type Rec = (oneshot::Sender<()>, JoinHandle<Result<(), String>>);
    /// Each emulator's recording, by its gRPC address.
    static RECS: Mutex<Option<HashMap<String, Rec>>> = Mutex::new(None);

    /// Stops and waits for the file. Needs no live emulator: one that shut down keeps what it sent.
    pub(crate) async fn stop(req: &Value) -> Result<Value, String> {
        let key = req["grpc"].as_str().unwrap_or("");
        let rec = lock(&RECS).get_or_insert_default().remove(key);
        let (stop, task) = rec.ok_or("This emulator isn't recording.")?;
        let _ = stop.send(());
        let done = task
            .await
            .map_err(|_| "The recording failed.".to_string())?;
        done.map(|()| json!({}))
    }

    /// Starts writing `path` from the first whole frame.
    pub(crate) async fn record(e: &Emu, req: &Value) -> Result<Value, String> {
        let key = req["grpc"].as_str().unwrap_or("").to_string();
        if lock(&RECS).get_or_insert_default().contains_key(&key) {
            return Err("This emulator is already recording.".into());
        }
        let path = req["path"].as_str().ok_or("No path given.")?;
        let path = CString::new(path).map_err(|_| "Bad path.")?;
        let mut frames = stream(e, ImgFormat::Rgb888, u32::MAX).await?;
        // An emulator still booting can send empty frames: wait a little for a whole one.
        let whole = async {
            loop {
                let img = (frames.message().await)
                    .map_err(words)?
                    .ok_or("The emulator ended the stream.")?;
                let (w, h) = size(&img);
                if valid_rgb(w, h, &img.image) {
                    return Ok::<_, String>(img);
                }
            }
        };
        let first = tokio::time::timeout(Duration::from_secs(3), whole)
            .await
            .map_err(|_| "The emulator sent no picture.")??;
        let (w, h) = size(&first);
        let writer = Writer(unsafe { android_rec_open(path.as_ptr(), w, h) });
        if writer.0.is_null() {
            return Err("Couldn't start an MP4 here.".into());
        }
        let start = Instant::now();
        writer.push(&first, 0.0);
        let (stop, mut stopped) = oneshot::channel();
        let task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut stopped => break,
                    got = next_frame(&mut frames) => match got {
                        Ok(Some(img)) => writer.push(&img, start.elapsed().as_secs_f64()),
                        // The stream ended: its last picture is held till Stop.
                        _ => {
                            let _ = (&mut stopped).await;
                            break;
                        }
                    },
                }
            }
            let at = start.elapsed().as_secs_f64();
            let closed = tokio::task::spawn_blocking(move || writer.close(at));
            match closed.await {
                Ok(true) => Ok(()),
                _ => Err("The recording couldn't be saved.".into()),
            }
        });
        lock(&RECS)
            .get_or_insert_default()
            .insert(key, (stop, task));
        Ok(json!({}))
    }

    /// Every recording finished whole, before the helper exits.
    pub(crate) async fn finish_all() {
        let all: Vec<Rec> = lock(&RECS)
            .get_or_insert_default()
            .drain()
            .map(|(_, r)| r)
            .collect();
        for (stop, task) in all {
            let _ = stop.send(());
            let _ = task.await;
        }
    }
}
