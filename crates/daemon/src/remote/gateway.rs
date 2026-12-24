//! Starts `brigadier-remote` beside this daemon's program: on macOS under its Seatbelt profile, on
//! Linux confining itself (remote-gateway/src/linux.rs), both with fd 3 its end of a socket pair
//! and fd 4 the TCP listener bound here on every interface; on Windows in an AppContainer and a
//! job (`container`), binding its own. The port is the one last used (`data/remote/port`) or a
//! free one. Frames on the channel are `[stream u32][kind u8]
//! [len u16][bytes]`: kind 0 data, 1 a peer's opening (its address), 2 a close; each goes to
//! `link` under the remote state's lock. Stream 0 is the relay's: kind 4 names it to the gateway,
//! kind 5 carries its control frames; its phone streams have the top bit set. Kind 7 on stream 0
//! asks for and answers a Direct introduction (`direct`); fd 5 is Direct's UDP socket.

use super::{STATE, State, bonjour, link, lock};
use brigadier_frames::wire::Stream;
use serde_json::Value;
use snow::TransportState;
use std::io::{self, Read, Write};
use std::net::Shutdown;
use std::path::Path;
use std::sync::{Arc, Mutex, mpsc};
use std::time::Duration;
use std::{fs, thread};

#[cfg(windows)]
use super::container::Child;
#[cfg(unix)]
use std::process::Child;

#[cfg(target_os = "macos")]
const PROFILE: &str = include_str!("../../../remote-gateway/sandbox.sb");
pub(super) const DATA: u8 = 0;
pub(super) const OPEN: u8 = 1;
pub(super) const CLOSE: u8 = 2;
pub(super) const RELAY: u8 = 4;
pub(super) const CONTROL: u8 = 5;
/// One push: its number, the push sender's signed URL and its text down, a newline between each;
/// its number, a newline and its answer up.
pub(super) const PUSH: u8 = 6;
pub(super) const DIRECT: u8 = 7;
/// A relay phone stream's id has this bit set.
pub(super) const TOP: u32 = 1 << 31;
/// Proposed: a gateway that takes no frame for this long is stuck, and is started again: the
/// daemon never waits on it with the remote state locked for longer.
const STUCK: Duration = Duration::from_secs(5);

pub(super) struct Gateway {
    child: Child,
    pub(super) port: u16,
    pub(super) out: Arc<Writer>,
    pub(super) bonjour: bonjour::Registration,
    /// Whether the TXT record says an offer is open.
    pub(super) open: bool,
}

impl Gateway {
    pub(super) fn pid(&self) -> i32 {
        self.child.id() as i32
    }

    pub(super) fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for Gateway {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub(super) fn start(data: &Path, public: &[u8]) -> io::Result<Gateway> {
    // Seatbelt matches the real path, so the program is named by it.
    let program = brigadier_frames::canonical(brigadier_frames::beside("brigadier-remote"))?;
    let saved = data.join("remote/port");
    let last = fs::read_to_string(&saved)
        .ok()
        .and_then(|p| p.trim().parse().ok());
    let (mut child, mut ours, out) = spawn(&program, last)?;
    let started = (|| {
        // First "confined and running" and its port; without it, it is ended here [D132].
        let mut ready = [0; 3];
        ours.set_read_timeout(Some(STUCK))?;
        if ours.read_exact(&mut ready).is_err() || ready[0] != 1 {
            return Err(io::Error::other(
                "The phone gateway couldn't confine itself, so it didn't start.",
            ));
        }
        ours.set_read_timeout(None)?;
        let port = u16::from_be_bytes([ready[1], ready[2]]);
        if last != Some(port) {
            brigadier_core::write_atomic(&saved, port.to_string().as_bytes())?;
        }
        out.set_write_timeout(Some(STUCK))?;
        Ok((
            port,
            out.try_clone()?,
            bonjour::register(port, &bonjour::txt(public, false))?,
        ))
    })();
    // Ended and reaped on any failure, so none is left running or a zombie.
    let (port, stop, bonjour) = match started {
        Ok(started) => started,
        Err(e) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e);
        }
    };
    let (to, from) = mpsc::sync_channel(1024);
    thread::spawn(move || write(out, from));
    let out = Arc::new(Writer { to, stop });
    thread::spawn(move || pump(ours));
    Ok(Gateway {
        child,
        port,
        out,
        bonjour,
        open: false,
    })
}

#[cfg(windows)]
fn spawn(program: &Path, last: Option<u16>) -> io::Result<(Child, Stream, Stream)> {
    super::container::spawn(program, last.unwrap_or(0), super::relay::dev())
}

/// The gateway, its channel to read and its channel to write.
#[cfg(unix)]
fn spawn(program: &Path, last: Option<u16>) -> io::Result<(Child, Stream, Stream)> {
    use std::net::{TcpListener, UdpSocket};
    use std::os::unix::io::AsRawFd;
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    // `::` takes IPv4 too: macOS and Linux sockets aren't IPv6-only unless asked.
    let listener = match last.map(|p: u16| TcpListener::bind(("::", p))) {
        Some(Ok(listener)) => listener,
        _ => TcpListener::bind(("::", 0))?,
    };
    let udp = UdpSocket::bind(("::", 0))?;
    let (ours, theirs) = Stream::pair()?;
    // Before the spawn, so nothing after it can fail and leave a child unreaped.
    let out = ours.try_clone()?;
    let fds = [theirs.as_raw_fd(), listener.as_raw_fd(), udp.as_raw_fd()];
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut profile = PROFILE.to_string();
        if super::relay::dev() {
            profile += "(allow network-outbound (remote ip \"localhost:*\"))\n";
        }
        let mut command = Command::new("/usr/bin/sandbox-exec");
        command
            .arg("-D")
            .arg(format!("GATEWAY={}", program.display()))
            .args(["-p", &profile])
            .arg(program);
        command
    };
    #[cfg(not(target_os = "macos"))]
    let mut command = Command::new(program);
    command
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::null());
    // Above 9 first, so placing one at 3, 4 or 5 never overwrites another; dup2 clears close-on-exec.
    unsafe {
        command.pre_exec(move || {
            for (fd, to) in fds.into_iter().zip([3, 4, 5]) {
                let high = libc::fcntl(fd, libc::F_DUPFD, 10);
                if high < 0 || libc::dup2(high, to) < 0 {
                    return Err(io::Error::last_os_error());
                }
                libc::close(high);
            }
            Ok(())
        })
    };
    // The gateway refuses to start without its rules; this says why before it is tried [D132].
    #[cfg(target_os = "linux")]
    {
        let abi = unsafe {
            libc::syscall(
                libc::SYS_landlock_create_ruleset,
                std::ptr::null::<u8>(),
                0,
                1,
            )
        };
        // EOPNOTSUPP: built into the kernel but left out of its boot settings.
        if abi < 0 && io::Error::last_os_error().raw_os_error() == Some(libc::EOPNOTSUPP) {
            return Err(io::Error::other(
                "Phone access needs Landlock, which isn't turned on in this computer's Linux boot settings.",
            ));
        }
        if abi < 4 {
            return Err(io::Error::other(
                "Phone access needs Linux 6.7 or later on this computer.",
            ));
        }
        if super::relay::dev() {
            command.env("BRIGADIER_RELAY_DEV", "1");
        }
    }
    let child = command.spawn()?;
    // Ours no more: a gateway that ends reads as the pair's end at once.
    drop(theirs);
    Ok((child, ours, out))
}

// One FIFO from STATE, including closes and handshake replies. Only this writer consumes
// sending nonces, and the transport lock covers a single Noise chunk, never socket I/O.
pub(super) struct Writer {
    to: mpsc::SyncSender<Job>,
    stop: Stream,
}

type Transport = Arc<Mutex<TransportState>>;

enum Job {
    Raw(u32, u8, Vec<u8>),
    Reply(u32, Transport, Value, bool, Option<mpsc::Sender<()>>),
}

impl Writer {
    fn queue(&self, job: Job) -> bool {
        if self.to.try_send(job).is_ok() {
            return true;
        }
        // A stuck gateway can't skip even one frame and keep using the same stream.
        let _ = self.stop.shutdown(Shutdown::Both);
        false
    }

    pub(super) fn reply(
        &self,
        id: u32,
        t: Transport,
        frame: Value,
        pack: bool,
        done: Option<mpsc::Sender<()>>,
    ) -> bool {
        self.queue(Job::Reply(id, t, frame, pack, done))
    }
}

pub(super) fn send(s: &State, stream: u32, kind: u8, bytes: &[u8]) -> bool {
    if bytes.len() > u16::MAX as usize {
        return false;
    }
    s.out
        .as_ref()
        .is_some_and(|out| out.queue(Job::Raw(stream, kind, bytes.to_vec())))
}

fn write(mut out: Stream, from: mpsc::Receiver<Job>) {
    for job in from {
        let sent = match job {
            Job::Raw(id, kind, bytes) => send_out(&mut out, id, kind, &bytes),
            Job::Reply(id, t, frame, pack, done) => {
                let sent = seal(&mut out, id, t, frame, pack);
                if let Some(done) = done {
                    let _ = done.send(());
                }
                sent
            }
        };
        if !sent {
            let _ = out.shutdown(Shutdown::Both);
            break;
        }
    }
}

fn seal(out: &mut Stream, id: u32, t: Transport, frame: Value, pack: bool) -> bool {
    let mut plain = vec![0; 4];
    if serde_json::to_writer(&mut plain, &frame).is_err() {
        return false;
    }
    let len = (plain.len() - 4) as u32;
    plain[..4].copy_from_slice(&len.to_be_bytes());
    // Independently compressed chunks, bounded by one Noise message on both sides.
    // 0xff can start neither the JSON's length (64 MiB max) nor any UTF-8 continuation.
    for chunk in plain.chunks(65535 - 16) {
        let mut packed = vec![];
        if pack && chunk.len() >= 1024 {
            packed.push(0xff);
            packed.extend(miniz_oxide::deflate::compress_to_vec(chunk, 1));
        }
        let bytes = if !packed.is_empty() && packed.len() < chunk.len() {
            &packed[..]
        } else {
            chunk
        };
        let mut sealed = vec![0; bytes.len() + 16];
        let Ok(n) = lock(&t).write_message(bytes, &mut sealed) else {
            return false;
        };
        if !send_out(out, id, DATA, &sealed[..n]) {
            return false;
        }
    }
    true
}

fn send_out(out: &mut Stream, stream: u32, kind: u8, bytes: &[u8]) -> bool {
    let Ok(len) = u16::try_from(bytes.len()) else {
        eprintln!(
            "brigadierd: gateway frame too large ({} bytes)",
            bytes.len()
        );
        return false;
    };
    let mut frame = Vec::with_capacity(7 + bytes.len());
    frame.extend(stream.to_be_bytes());
    frame.push(kind);
    frame.extend(len.to_be_bytes());
    frame.extend(bytes);
    out.write_all(&frame).is_ok()
}

/// The gateway's frames, until it goes.
fn pump(mut from: Stream) {
    let mut head = [0; 7];
    while from.read_exact(&mut head).is_ok() {
        let stream = u32::from_be_bytes([head[0], head[1], head[2], head[3]]);
        let mut bytes = vec![0; u16::from_be_bytes([head[5], head[6]]) as usize];
        if from.read_exact(&mut bytes).is_err() {
            break;
        }
        link::frame(&mut lock(&STATE), stream, head[4], &bytes);
    }
}
