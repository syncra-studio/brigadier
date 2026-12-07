//! An agent action's settle: the screen's frames counted from a tiny stream till they stop.

use crate::pb::{self, image_format::ImgFormat};
use crate::{emu, lock, words};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::task::AbortHandle;

/// A settle's frame count (crates/cli/src/sim/screen.rs): a tiny stream of the screen, counted, never
/// encoded. Its frames, the last one's time, whether it was cancelled, when it was armed, and its stream.
struct Count {
    frames: u64,
    last: Instant,
    cancel: bool,
    made: Instant,
    task: Option<AbortHandle>,
}

static QUIETS: Mutex<Option<HashMap<String, Arc<Mutex<Count>>>>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);

/// `quiet`: armed at once, counting from the screen as it is now (the stream's first image).
pub(crate) async fn quiet(req: &Value) -> Result<Value, String> {
    let e = emu(req).await?;
    let format = pb::ImageFormat {
        format: ImgFormat::Rgb888 as i32,
        width: 48,
        height: 48,
        ..Default::default()
    };
    let stream = e.client.clone().stream_screenshot(format).await;
    let mut frames = stream.map_err(words)?.into_inner();
    let _ = tokio::time::timeout(Duration::from_millis(500), frames.message()).await;
    let now = Instant::now();
    let count = Arc::new(Mutex::new(Count {
        frames: 0,
        last: now,
        cancel: false,
        made: now,
        task: None,
    }));
    let counting = count.clone();
    lock(&count).task = Some(
        // Never settled (the input failed and no cancel came): the stream closes after a minute.
        tokio::spawn(async move {
            let counted = async {
                while let Ok(Some(_)) = frames.message().await {
                    let mut c = lock(&counting);
                    c.frames += 1;
                    c.last = Instant::now();
                }
            };
            let _ = tokio::time::timeout(Duration::from_secs(60), counted).await;
        })
        .abort_handle(),
    );
    let token = NEXT.fetch_add(1, Ordering::Relaxed).to_string();
    let mut quiets = lock(&QUIETS);
    let quiets = quiets.get_or_insert_default();
    quiets.retain(|_, c| lock(c).made.elapsed() < Duration::from_secs(60));
    quiets.insert(token.clone(), count);
    Ok(json!({"quiet": token}))
}

/// `settle`, once the input went: when no frame came for `still` ms (200; 300 for a first one), or at
/// its cap; `cancel` ends a waiting one at once.
pub(crate) async fn settle(req: &Value) -> Result<Value, String> {
    let token = req["quiet"].as_str().unwrap_or("");
    let count =
        (lock(&QUIETS).get_or_insert_default().get(token).cloned()).ok_or("No such quiet.")?;
    // Cancelled: the stream closes now; a settle waiting on it answers cancelled.
    if req["cancel"] == true {
        let mut c = lock(&count);
        c.cancel = true;
        if let Some(t) = c.task.take() {
            t.abort();
        }
        drop(c);
        lock(&QUIETS).get_or_insert_default().remove(token);
        return Ok(json!({}));
    }
    let cap = Duration::from_millis(req["cap"].as_f64().unwrap_or(2000.0) as u64);
    let still = Duration::from_millis(req["still"].as_f64().unwrap_or(200.0) as u64);
    let (sent, at) = (lock(&count).frames, Instant::now());
    let out = loop {
        tokio::time::sleep(Duration::from_millis(8)).await;
        let c = lock(&count);
        let changed = c.frames > 0;
        if c.cancel {
            break json!({"cancelled": true, "changed": changed, "frames": c.frames});
        }
        let quiet = match c.frames == sent {
            true => at.elapsed() >= still.max(Duration::from_millis(300)),
            false => c.last.elapsed() >= still,
        };
        if quiet || at.elapsed() >= cap {
            break json!({"changed": changed, "quiet": quiet, "frames": c.frames});
        }
    };
    if let Some(t) = &lock(&count).task {
        t.abort();
    }
    lock(&QUIETS).get_or_insert_default().remove(token);
    Ok(out)
}
