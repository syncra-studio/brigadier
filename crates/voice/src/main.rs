//! `brigadier-voice`: Brigadier's optional Voice integration helper [D151].
//! Speaks newline-delimited JSON on stdin/stdout to `brigadierd`: keeps the Parakeet speech model
//! loaded across clips and lets it go after `IDLE` so idle sessions hold no RAM.

use serde_json::{Value, json};
use std::io::{self, BufRead, Write};

#[cfg(feature = "voice")]
mod engine {
    use base64::Engine;
    use std::io;
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Condvar, Mutex, MutexGuard};
    use std::thread::{self, JoinHandle};
    use std::time::{Duration, Instant};
    use symphonia::core::codecs::audio::AudioDecoderOptions;
    use symphonia::core::formats::probe::Hint;
    use symphonia::core::formats::{FormatOptions, TrackType};
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::MetadataOptions;
    use transcribe_cpp::{Model, RunOptions, Session};

    /// A clip as sent, and its length once decoded [D152: 5 minutes, a little over for the stop].
    const MAX_CLIP: usize = 12 << 20;
    const RATE: usize = 16_000;
    const MAX_SAMPLES: usize = RATE * 310;
    /// How long the model stays loaded after its last clip; it holds about 1 GB.
    const IDLE: Duration = Duration::from_secs(300);

    type Slot = Mutex<Option<(PathBuf, Session, Instant)>>;

    fn lock(slot: &Slot) -> MutexGuard<'_, Option<(PathBuf, Session, Instant)>> {
        slot.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The loaded model, and the thread that lets it go after `IDLE`, woken to end with it.
    pub(crate) struct Holder {
        slot: Arc<(Slot, Condvar)>,
        idle: Mutex<Option<JoinHandle<()>>>,
    }

    /// Lets the model go at the end, and waits for the idle thread to end: Metal aborts an exit
    /// with a model still loaded.
    impl Drop for Holder {
        fn drop(&mut self) {
            *lock(&self.slot.0) = None;
            self.slot.1.notify_all();
            if let Some(idle) = self
                .idle
                .get_mut()
                .unwrap_or_else(|e| e.into_inner())
                .take()
            {
                let _ = idle.join();
            }
        }
    }

    impl Holder {
        pub(crate) fn new() -> Self {
            Self {
                slot: Arc::new((Mutex::new(None), Condvar::new())),
                idle: Mutex::new(None),
            }
        }

        /// Lets the model go and exits, holding it so nothing loads it again meanwhile.
        #[cfg(unix)]
        pub(crate) fn quit(&self) -> ! {
            let mut guard = lock(&self.slot.0);
            *guard = None;
            std::process::exit(0)
        }

        pub(crate) fn transcribe(&self, model: &Path, clip: &str) -> io::Result<String> {
            if !model.is_file() {
                return Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    "The voice model isn't on this computer yet.",
                ));
            }
            if clip.len() > MAX_CLIP * 4 / 3 + 4 {
                return Err(io::Error::other("That clip is too long."));
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(clip)
                .map_err(|_| io::Error::other("That clip isn't audio."))?;
            let pcm = decode(bytes)?;
            let Some(speech) = speech(&pcm) else {
                return Ok(String::new());
            };
            let mut guard = lock(&self.slot.0);
            let reload = guard.as_ref().is_none_or(|(p, _, _)| p != model);
            if reload {
                static QUIET: std::sync::Once = std::sync::Once::new();
                QUIET.call_once(transcribe_cpp::disable_logging);
                let session = Model::load(model)
                    .and_then(|m| m.session())
                    .map_err(|e| io::Error::other(format!("Couldn't load the voice model: {e}")))?;
                let first = guard.is_none();
                *guard = Some((model.to_path_buf(), session, Instant::now()));
                if first {
                    let slot = self.slot.clone();
                    let idle = thread::spawn(move || {
                        let (slot, wake) = &*slot;
                        let mut guard = lock(slot);
                        while let Some((_, _, used)) = &*guard {
                            let Some(left) = IDLE.checked_sub(used.elapsed()) else {
                                *guard = None;
                                return;
                            };
                            guard = wake
                                .wait_timeout(guard, left)
                                .unwrap_or_else(|e| e.into_inner())
                                .0;
                        }
                    });
                    // The last one ended with its model.
                    *self.idle.lock().unwrap_or_else(|e| e.into_inner()) = Some(idle);
                }
            }
            let (_, session, used) = guard.as_mut().expect("loaded above");
            let heard = session.run(speech, &RunOptions::default());
            *used = Instant::now();
            let heard = heard
                .map_err(|e| io::Error::other(format!("Couldn't turn that into text: {e}")))?;
            Ok(heard.text.trim().to_string())
        }
    }

    /// The clip as 16 kHz mono: an m4a from the phone, a wav from the desktop, or any other the
    /// enabled formats read.
    fn decode(bytes: Vec<u8>) -> io::Result<Vec<f32>> {
        fn bad<E>(_: E) -> io::Error {
            io::Error::other("That clip isn't audio this computer can read.")
        }
        let mss = MediaSourceStream::new(Box::new(io::Cursor::new(bytes)), Default::default());
        let mut format = symphonia::default::get_probe()
            .probe(
                &Hint::new(),
                mss,
                FormatOptions::default(),
                MetadataOptions::default(),
            )
            .map_err(bad)?;
        let track = format
            .default_track(TrackType::Audio)
            .ok_or_else(|| bad(()))?;
        let id = track.id;
        let params = (track.codec_params.as_ref())
            .and_then(|p| p.audio())
            .ok_or_else(|| bad(()))?;
        let mut decoder = symphonia::default::get_codecs()
            .make_audio_decoder(params, &AudioDecoderOptions::default())
            .map_err(bad)?;
        let (mut mono, mut rate, mut frame) = (Vec::new(), 0, Vec::new());
        while let Some(packet) = format.next_packet().map_err(bad)? {
            if packet.track_id != id {
                continue;
            }
            let Ok(buf) = decoder.decode(&packet) else {
                continue;
            };
            let channels = buf.spec().channels().count().max(1);
            rate = buf.spec().rate() as usize;
            frame.resize(buf.samples_interleaved(), 0f32);
            buf.copy_to_slice_interleaved(&mut frame);
            mono.extend(
                frame
                    .chunks(channels)
                    .map(|c| c.iter().sum::<f32>() / channels as f32),
            );
            if rate > 0 && mono.len() / rate > MAX_SAMPLES / RATE {
                return Err(io::Error::other("That clip is over 5 minutes."));
            }
        }
        if rate == 0 || rate == RATE {
            return Ok(mono);
        }
        let step = rate as f64 / RATE as f64;
        let n = (mono.len() as f64 / step) as usize;
        Ok((0..n)
            .map(|i| {
                let at = i as f64 * step;
                let (j, t) = (at as usize, (at.fract()) as f32);
                let next = mono.get(j + 1).copied().unwrap_or(mono[j]);
                mono[j] + (next - mono[j]) * t
            })
            .collect())
    }

    /// The clip from its first sound to its last, by loudness per 30 ms; None when there's under
    /// 0.3 s of it or no voice in it, so silence and room noise never come back as invented words.
    fn speech(pcm: &[f32]) -> Option<&[f32]> {
        const FRAME: usize = RATE * 30 / 1000;
        let loud: Vec<f32> = pcm
            .chunks(FRAME)
            .map(|f| (f.iter().map(|s| s * s).sum::<f32>() / f.len() as f32).sqrt())
            .collect();
        let mut sorted = loud.clone();
        sorted.sort_by(f32::total_cmp);
        let floor = sorted.get(sorted.len() / 10).copied().unwrap_or(0.0);
        let over = (floor * 3.0).max(0.006);
        let heard: Vec<usize> = (0..loud.len()).filter(|&i| loud[i] > over).collect();
        if heard.len() < 10 {
            return None;
        }
        let frame = |i: usize| &pcm[i * FRAME..((i + 1) * FRAME).min(pcm.len())];
        if heard.iter().filter(|&&i| voiced(frame(i))).take(4).count() < 4 {
            return None;
        }
        let pad = 8;
        let from = heard[0].saturating_sub(pad) * FRAME;
        let to = ((heard[heard.len() - 1] + 1 + pad) * FRAME).min(pcm.len());
        Some(&pcm[from..to])
    }

    /// A frame that repeats itself at a voice's pitch, 80 to 400 Hz.
    fn voiced(frame: &[f32]) -> bool {
        let x: Vec<f32> = frame.windows(2).map(|w| w[1] - 0.97 * w[0]).collect();
        let mut e = vec![0f32; x.len() + 1];
        for (i, s) in x.iter().enumerate() {
            e[i + 1] = e[i] + s * s;
        }
        let n = x.len();
        (RATE / 400..=RATE / 80)
            .take_while(|&lag| lag < n)
            .any(|lag| {
                let ab: f32 = x[..n - lag].iter().zip(&x[lag..]).map(|(a, b)| a * b).sum();
                ab > 0.5 * ((e[n - lag] - e[0]) * (e[n] - e[lag])).sqrt()
            })
    }
}

#[cfg(not(feature = "voice"))]
mod engine {
    use std::io;
    use std::path::Path;

    pub(crate) struct Holder;
    impl Holder {
        pub(crate) fn new() -> Self {
            Self
        }
        #[cfg(unix)]
        pub(crate) fn quit(&self) -> ! {
            std::process::exit(0)
        }
        pub(crate) fn transcribe(&self, _model: &Path, _clip: &str) -> io::Result<String> {
            Err(io::Error::other(
                "This build of brigadier-voice was compiled without the speech engine.",
            ))
        }
    }
}

/// A stop by signal lets the model go first too. Blocked in every thread, they're taken by one
/// of their own.
#[cfg(unix)]
fn on_stop(holder: std::sync::Weak<engine::Holder>) {
    unsafe {
        let mut set: libc::sigset_t = std::mem::zeroed();
        libc::sigemptyset(&mut set);
        libc::sigaddset(&mut set, libc::SIGTERM);
        libc::sigaddset(&mut set, libc::SIGINT);
        libc::pthread_sigmask(libc::SIG_BLOCK, &set, std::ptr::null_mut());
        std::thread::spawn(move || {
            let mut sig = 0;
            libc::sigwait(&set, &mut sig);
            match holder.upgrade() {
                Some(holder) => holder.quit(),
                None => std::process::exit(0),
            }
        });
    }
}

fn main() {
    let holder = std::sync::Arc::new(engine::Holder::new());
    #[cfg(unix)]
    on_stop(std::sync::Arc::downgrade(&holder));
    let stdin = io::stdin();
    let mut stdout = io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let req: Value = serde_json::from_str(&line).unwrap_or_default();
        let id = req["id"].clone();
        let reply = match req["op"].as_str() {
            Some("quit") => {
                let _ = writeln!(stdout, "{}", json!({"id": id, "ok": true}));
                let _ = stdout.flush();
                break;
            }
            Some("transcribe") => {
                let model = std::path::Path::new(req["model"].as_str().unwrap_or(""));
                let clip = req["clip"].as_str().unwrap_or("");
                match holder.transcribe(model, clip) {
                    Ok(text) => json!({"id": id, "ok": true, "text": text}),
                    Err(e) if e.kind() == io::ErrorKind::NotFound => {
                        json!({"id": id, "ok": false, "missing": true, "error": e.to_string()})
                    }
                    Err(e) => json!({"id": id, "ok": false, "error": e.to_string()}),
                }
            }
            _ => json!({"id": id, "ok": false, "error": "unknown voice op"}),
        };
        if writeln!(stdout, "{reply}").is_err() || stdout.flush().is_err() {
            break;
        }
    }
}
