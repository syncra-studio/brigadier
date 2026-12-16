//! Voice from the phone [D151]: the model's state, its download (a tap, as the desktop's sheet),
//! and a clip turned into text. Removing the model stays the desktop's, in its Settings. A clip is
//! base64 within the link's 16 MiB; each device turns at most six a minute.

use super::allow::{Ctx, Fail, REFUSED};
use super::fresh::Need;
use super::lock;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

const MAX_CLIP: usize = 16 << 20;
const PER_MINUTE: usize = 6;
pub(super) const SLOW: &str = "That's a lot of voice clips; try again in a minute.";
static TURNED: LazyLock<Mutex<HashMap<String, Vec<Instant>>>> = LazyLock::new(Mutex::default);

pub(super) fn row(cx: &Ctx, args: &[String]) -> Result<Option<Need>, Fail> {
    match (args.get(1).map(String::as_str), args.len()) {
        (Some("status" | "get"), 2) => {}
        (Some("transcribe"), 3) if clip(&args[2]) => turn(cx.device, Instant::now())?,
        _ => return Err(REFUSED),
    }
    Ok(None)
}

fn clip(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= MAX_CLIP
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
}

fn turn(device: &str, now: Instant) -> Result<(), Fail> {
    let mut turned = lock(&TURNED);
    let times = turned.entry(device.into()).or_default();
    times.retain(|t| now.duration_since(*t) < Duration::from_secs(60));
    if times.len() >= PER_MINUTE {
        return Err(SLOW);
    }
    times.push(now);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clips_are_base64_within_the_link() {
        assert!(clip("UklGRiQAAABXQVZF+/=="));
        assert!(!clip(""));
        assert!(!clip("--flag"));
        assert!(!clip("a b"));
        assert!(!clip(&"A".repeat(MAX_CLIP + 1)));
    }

    #[test]
    fn six_a_minute_per_device() {
        let t = Instant::now();
        for _ in 0..PER_MINUTE {
            assert!(turn("test-voice-a", t).is_ok());
        }
        assert_eq!(turn("test-voice-a", t), Err(SLOW));
        assert!(turn("test-voice-b", t).is_ok());
        assert!(turn("test-voice-a", t + Duration::from_secs(61)).is_ok());
    }
}
