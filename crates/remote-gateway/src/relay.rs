//! The relay (remote design §4, step 2): one outbound WebSocket to the URL the daemon names (kind
//! `RELAY` on stream 0; empty ends it), TLS by rustls with Mozilla's roots compiled in, so the
//! sandbox opens only port 443 and the resolver. One URL is one attempt: the daemon signs each
//! and decides when to try again. The relay's text frames go up to the daemon and the daemon's
//! back (kind `CONTROL`), unread: the daemon holds the relay key and signs. Each phone stream the
//! relay opens reaches the daemon as a gateway stream with the top bit set, its address as
//! `relay:<ip>`.

use std::collections::{HashMap, HashSet, VecDeque};
use std::error::Error;
use std::io;
use std::net::{Shutdown, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tokio::sync::Notify;
use tungstenite::Message;

use super::lock;

pub const RELAY: u8 = 4;
pub const CONTROL: u8 = 5;
pub const PUSH: u8 = 6;
pub const TOP: u32 = 1 << 31;
/// From this process only: a stream that fell behind is closed at both ends.
const CUT: u8 = 255;
/// A relay silent this long is asked for a sign of life, and given up on without one in `PONG_TIMEOUT`.
const PING: Duration = Duration::from_secs(15);
const PONG_TIMEOUT: Duration = Duration::from_secs(10);
const DEADLINE: Duration = Duration::from_secs(10);
/// The relay's opens limit is 10 a minute per address; a push it refuses waits out the minute,
/// at most three times, inside the `SIGNED` its signature holds.
const WAIT: Duration = Duration::from_secs(61);
/// A push older than this, waiting behind others, would be refused: it's answered unsent instead.
const SIGNED: Duration = Duration::from_secs(300);
const TRANSIENT_WAIT: Duration = Duration::from_secs(2);
/// Frames waiting for a slow relay, control ones apart: a phone stream's that doesn't fit its own
/// queue ends that stream alone, a control one the socket.
const CONTROL_QUEUE: usize = 256;
// Allow a full 64 MiB snapshot with transport overhead. Small updates cost their bytes too.
const STREAM_BYTES: usize = 65 << 20;
const ENTRY: usize = 64;
/// Frames sent before the relay's are read again.
const BATCH: usize = 64;
/// Pushes waiting their turn; past it they're dropped.
const PUSHES: usize = 128;

#[path = "relay/socket.rs"]
mod socket;
use socket::{Socket, connect};

/// What the daemon sends the relay: a stream (0 for a control frame), a kind and its bytes.
type Out = (u32, u8, Vec<u8>);
type StreamQueue = (usize, VecDeque<(u8, Vec<u8>)>);

/// The phone streams' frames, each stream's queue apart and sent in turn, so one phone's burst
/// never holds up or ends another's.
#[derive(Default)]
struct Phones {
    queues: HashMap<u32, StreamQueue>,
    /// The streams with frames waiting, the next to send first.
    turns: VecDeque<u32>,
    /// Streams cut for falling behind, until the cut goes: nothing more of theirs goes, as it
    /// would follow a gap. Once it went, `carry` drops theirs as a stream it doesn't know.
    cut: HashSet<u32>,
}

impl Phones {
    /// The next stream's oldest frame.
    fn next(&mut self) -> Option<Out> {
        let id = self.turns.pop_front()?;
        let (used, queue) = self.queues.get_mut(&id)?;
        let (kind, bytes) = queue.pop_front()?;
        *used -= bytes.len() + ENTRY;
        match queue.is_empty() {
            true => _ = self.queues.remove(&id),
            false => self.turns.push_back(id),
        }
        Some((id, kind, bytes))
    }
}

/// One attempt's way out: control frames and cuts go before the phone streams' own frames.
struct Lanes {
    control: SyncSender<Out>,
    phones: Arc<Mutex<Phones>>,
    wake: Arc<Notify>,
}

impl Lanes {
    /// Queues a frame. False when even the control lane is full: the relay itself is stuck. A lane
    /// whose attempt has ended takes nothing; the daemon is told of that end by `run`.
    fn queue(&mut self, id: u32, kind: u8, bytes: Vec<u8>) -> bool {
        let fits = |lane: &SyncSender<Out>, wake: &Notify, frame| {
            let ok = !matches!(lane.try_send(frame), Err(TrySendError::Full(_)));
            if ok {
                wake.notify_one();
            }
            ok
        };
        if id == 0 {
            return fits(&self.control, &self.wake, (id, kind, bytes));
        }
        // With the attempt over, as a lane whose end is gone, nothing waits to be sent.
        let over = Arc::strong_count(&self.phones) == 1;
        let mut phones = lock(&self.phones);
        let phones = &mut *phones;
        if over || phones.cut.contains(&id) {
            return true;
        }
        let (used, queue) = phones.queues.entry(id).or_default();
        *used += bytes.len() + ENTRY;
        if *used <= STREAM_BYTES {
            if queue.is_empty() {
                phones.turns.push_back(id);
            }
            queue.push_back((kind, bytes));
            self.wake.notify_one();
            return true;
        }
        phones.queues.remove(&id);
        phones.turns.retain(|turn| *turn != id);
        phones.cut.insert(id);
        fits(&self.control, &self.wake, (id, CUT, vec![]))
    }
}

#[derive(Default)]
pub struct Relay {
    generation: Arc<AtomicU64>,
    to: Mutex<Option<Lanes>>,
    /// The current attempt's socket, shut at once when the daemon names another URL or none.
    socket: Arc<Mutex<Option<TcpStream>>>,
    pushes: OnceLock<SyncSender<(Instant, Vec<u8>)>>,
}

/// A frame from the daemon for the relay: a new URL, a control frame, or a phone stream's.
pub fn from_daemon(relay: &Relay, id: u32, kind: u8, bytes: Vec<u8>, daemon: &super::Daemon) {
    if id == 0 && kind == PUSH {
        // One at a time, in order: a push held back by the limit never lands after a later one,
        // whose higher counter would make the phone take it for a replay.
        let to = relay.pushes.get_or_init(|| {
            let (tx, rx) = mpsc::sync_channel::<(Instant, Vec<u8>)>(PUSHES);
            let daemon = daemon.clone();
            thread::spawn(move || rx.iter().for_each(|(at, bytes)| push(at, &bytes, &daemon)));
            tx
        });
        // Never waited on: this thread carries every phone's frames.
        if to.try_send((Instant::now(), bytes)).is_err() {
            eprintln!("brigadier-remote: a push was dropped: too many are waiting");
        }
    } else if id == 0 && kind == RELAY {
        // Under the lock an attempt reports its end under, so a replaced one never reports after.
        let mut slot = lock(&relay.socket);
        let generation = relay.generation.fetch_add(1, Ordering::SeqCst) + 1;
        if let Some(old) = slot.take() {
            let _ = old.shutdown(Shutdown::Both);
        }
        drop(slot);
        let (control, control_rx) = mpsc::sync_channel(CONTROL_QUEUE);
        let phones = Arc::new(Mutex::new(Phones::default()));
        let wake = Arc::new(Notify::new());
        let old_lanes = std::mem::replace(
            &mut *lock(&relay.to),
            (!bytes.is_empty()).then(|| Lanes {
                control,
                phones: phones.clone(),
                wake: wake.clone(),
            }),
        );
        if let Some(old) = old_lanes {
            old.wake.notify_one();
        }
        if let Ok(url) = String::from_utf8(bytes)
            && !url.is_empty()
        {
            let (current, socket, daemon) = (
                relay.generation.clone(),
                relay.socket.clone(),
                daemon.clone(),
            );
            let rx = (control_rx, phones, wake);
            thread::spawn(move || run(&url, generation, &current, &socket, &rx, &daemon));
        }
    } else if let Some(to) = &mut *lock(&relay.to)
        && !to.queue(id, kind, bytes)
    {
        // A relay this far behind is a failed one: ending it makes the daemon connect and send all again.
        if let Some(socket) = &*lock(&relay.socket) {
            let _ = socket.shutdown(Shutdown::Both);
        }
    }
}

/// One attempt and the socket's life. Only the current attempt reports its end: a replaced one's
/// streams are already forgotten by the daemon.
fn run(
    url: &str,
    generation: u64,
    current: &AtomicU64,
    socket: &Mutex<Option<TcpStream>>,
    rx: &(Receiver<Out>, Arc<Mutex<Phones>>, Arc<Notify>),
    daemon: &super::Daemon,
) {
    let live = || current.load(Ordering::SeqCst) == generation;
    let mut streams = HashSet::new();
    // The socket is kept before its handshakes, so a new URL or none can shut it mid-way. Checked
    // under the lock the daemon's next URL takes: a replaced attempt never stores its socket.
    let keep = |tcp: TcpStream| {
        let mut slot = lock(socket);
        if live() {
            *slot = Some(tcp);
        }
        live()
    };
    let code = match connect(url, &keep) {
        Ok(None) => return,
        Ok(Some(ws)) => carry(ws, &live, rx, daemon, &mut streams),
        Err(e) => {
            eprintln!("brigadier-remote: the relay: {e}");
            0
        }
    };
    // Checked under the lock a new URL takes, but not held while writing to the daemon, which may
    // be waiting on this gateway: the daemon drops a stale `closed` by its `n`, and a stale stream
    // close could only meet a new attempt's stream of the same random 31-bit id.
    let current = {
        let _held = lock(socket);
        live()
    };
    if !current {
        return;
    }
    for id in streams {
        let _ = super::send(daemon, TOP | id, super::CLOSE, &[]);
    }
    // `n`: which of the daemon's URLs this was, counting from the first since the gateway started.
    let closed = format!(r#"{{"t":"closed","code":{code},"n":{generation}}}"#);
    let _ = super::send(daemon, 0, CONTROL, closed.as_bytes());
}

/// One push (relay-wire rev 4): its own socket to the push sender, apart from the relay's, so it
/// goes with the relay off; the push's text out, the sender's answer back up unread after the
/// push's number, or a `pushed` with the close code (0: no answer). Refused by the opens limit, it
/// is sent again while its signature, from `at`, still holds; so a stale one never holds up the rest.
fn push(at: Instant, bytes: &[u8], daemon: &super::Daemon) {
    let text = String::from_utf8_lossy(bytes);
    let Some((seq, (url, text))) =
        (text.split_once('\n')).and_then(|(seq, rest)| Some((seq, rest.split_once('\n')?)))
    else {
        return;
    };
    let is_limited = |a: &str| a.contains("\"code\":4429") || a.contains("\"status\":4429");
    let is_transient = |a: &str| a.contains("\"code\":0") || a.contains("\"status\":502");
    let holds = |wait: Duration| at.elapsed() + wait < SIGNED;
    let mut answer = if holds(Duration::ZERO) {
        once(url, text)
    } else {
        r#"{"t":"pushed","code":0}"#.into()
    };
    if is_transient(&answer) && holds(TRANSIENT_WAIT) {
        thread::sleep(TRANSIENT_WAIT);
        answer = once(url, text);
    }
    for _ in 0..3 {
        if !is_limited(&answer) || !holds(WAIT) {
            break;
        }
        thread::sleep(WAIT);
        answer = once(url, text);
    }
    let _ = super::send(daemon, 0, PUSH, format!("{seq}\n{answer}").as_bytes());
}

fn once(url: &str, text: &str) -> String {
    let answer = (|| -> Result<String, Box<dyn Error>> {
        let mut ws = connect(url, &|_| true)?.ok_or("no socket")?;
        ws.send(Message::text(text))?;
        let until = Instant::now() + DEADLINE;
        while Instant::now() < until {
            match ws.read() {
                Ok(Message::Text(answer)) => {
                    let _ = ws.close(None);
                    let _ = ws.flush();
                    return Ok(answer.to_string());
                }
                Ok(Message::Close(f)) => {
                    let code = f.map_or(0, |f| u16::from(f.code));
                    return Ok(format!(r#"{{"t":"pushed","code":{code}}}"#));
                }
                Ok(_) => {}
                Err(tungstenite::Error::Io(e))
                    if matches!(
                        e.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                    ) => {}
                Err(e) => return Err(e.into()),
            }
        }
        Err("no answer".into())
    })();
    answer.unwrap_or_else(|e| {
        eprintln!("brigadier-remote: a push: {e}");
        r#"{"t":"pushed","code":0}"#.into()
    })
}

/// The daemon's frames out, the relay's in, until either side ends. Returns the relay's close code.
fn carry(
    mut ws: Socket,
    live: &dyn Fn() -> bool,
    rx: &(Receiver<Out>, Arc<Mutex<Phones>>, Arc<Notify>),
    daemon: &super::Daemon,
    streams: &mut HashSet<u32>,
) -> u16 {
    let Ok(rt) = tokio::runtime::Builder::new_current_thread()
        .enable_io()
        .enable_time()
        .build()
    else {
        return 0;
    };
    rt.block_on(async move {
        if ws.get_mut().upgrade_async().is_err() {
            return 0;
        }
        let code = carry_async(&mut ws, live, rx, daemon, streams).await;
        let _ = ws.close(None);
        let _ = ws.flush();
        code
    })
}

async fn carry_async(
    ws: &mut Socket,
    live: &dyn Fn() -> bool,
    (control, phones, wake): &(Receiver<Out>, Arc<Mutex<Phones>>, Arc<Notify>),
    daemon: &super::Daemon,
    streams: &mut HashSet<u32>,
) -> u16 {
    let mut stalled = None;
    let mut heard = Instant::now();
    let mut pong_due: Option<Instant> = None;
    while live() {
        // Tungstenite retains a partial write. Flush it, never send the same Noise frame twice.
        if stalled.is_some() && !progress(ws.flush(), &mut stalled) {
            return 0;
        }
        let mut more_out = false;
        for step in 0..BATCH {
            if stalled.is_some() {
                break;
            }
            let next = control.try_recv().ok().or_else(|| lock(phones).next());
            let Some((id, kind, bytes)) = next else {
                break;
            };
            if step + 1 == BATCH {
                more_out = true;
            }
            let message = if id == 0 {
                Message::text(String::from_utf8_lossy(&bytes).into_owned())
            } else {
                let ends = kind == super::CLOSE || kind == CUT;
                if kind == CUT {
                    lock(phones).cut.remove(&id);
                }
                let phone = id & !TOP;
                let known = match ends {
                    true => streams.remove(&phone),
                    false => streams.contains(&phone),
                };
                if !known {
                    continue;
                }
                if kind == CUT {
                    eprintln!("brigadier-remote: phone stream {id} fell behind and was closed");
                    let _ = super::send(daemon, id, super::CLOSE, &[]);
                }
                let mut frame = phone.to_be_bytes().to_vec();
                frame.push(if ends { super::CLOSE } else { kind });
                frame.extend(bytes);
                Message::binary(frame)
            };
            if !live() || !progress(ws.send(message), &mut stalled) {
                return 0;
            }
        }
        if stalled.is_none() && pong_due.is_none() && heard.elapsed() >= PING {
            if !progress(ws.send(Message::Ping(Default::default())), &mut stalled) {
                return 0;
            }
            pong_due = Some(Instant::now() + PONG_TIMEOUT);
        }
        let read = ws.read();
        // Any frame is a sign of life, the Pong or not.
        if read.is_ok() {
            (heard, pong_due) = (Instant::now(), None);
        }
        match read {
            Ok(Message::Text(text)) => {
                let _ = super::send(daemon, 0, CONTROL, text.as_bytes());
            }
            Ok(Message::Binary(frame)) if frame.len() >= 5 => {
                let id = u32::from_be_bytes([frame[0], frame[1], frame[2], frame[3]]) & !TOP;
                let (kind, bytes) = (frame[4], &frame[5..]);
                if !phone(ws, daemon, streams, id, kind, bytes, &mut stalled) {
                    return 0;
                }
            }
            Ok(Message::Close(frame)) => return frame.map_or(0, |f| f.code.into()),
            Ok(_) => {}
            Err(tungstenite::Error::Io(e))
                if matches!(
                    e.kind(),
                    io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                ) =>
            {
                // Looked at only with nothing left to read: a half-open socket never says it died.
                if pong_due.is_some_and(|due| Instant::now() >= due) {
                    eprintln!("brigadier-remote: the relay stopped answering");
                    return 0;
                }
                if more_out && stalled.is_none() {
                    continue;
                }
                let Some(tcp) = ws.get_ref().async_tcp() else {
                    return 0;
                };
                let mut deadline = pong_due.unwrap_or_else(|| heard + PING);
                if let Some(since) = stalled {
                    deadline = deadline.min(since + DEADLINE);
                }
                tokio::select! {
                    _ = tcp.readable() => {}
                    _ = tcp.writable(), if stalled.is_some() => {}
                    _ = wake.notified() => {}
                    _ = tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)) => {}
                }
            }
            Err(_) => return 0,
        }
    }
    0
}

fn progress(result: tungstenite::Result<()>, stalled: &mut Option<Instant>) -> bool {
    match result {
        Ok(()) => {
            *stalled = None;
            true
        }
        Err(tungstenite::Error::Io(e))
            if matches!(
                e.kind(),
                io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
            ) =>
        {
            stalled.get_or_insert_with(Instant::now).elapsed() < DEADLINE
        }
        _ => false,
    }
}

/// One phone stream's frame from the relay, to the daemon. False when the socket failed.
fn phone(
    ws: &mut Socket,
    daemon: &super::Daemon,
    streams: &mut HashSet<u32>,
    id: u32,
    kind: u8,
    bytes: &[u8],
    stalled: &mut Option<Instant>,
) -> bool {
    match kind {
        super::OPEN if streams.len() >= super::MAX_STREAMS || id == 0 => {
            let mut frame = id.to_be_bytes().to_vec();
            frame.push(super::CLOSE);
            return progress(ws.send(Message::binary(frame)), stalled);
        }
        super::OPEN => {
            streams.insert(id);
            let from = format!("relay:{}", String::from_utf8_lossy(bytes));
            let _ = super::send(daemon, TOP | id, super::OPEN, from.as_bytes());
        }
        // A Noise message is at most 65,535 bytes: anything longer isn't one.
        super::DATA if streams.contains(&id) && bytes.len() <= usize::from(u16::MAX) => {
            let _ = super::send(daemon, TOP | id, super::DATA, bytes);
        }
        super::CLOSE if streams.remove(&id) => {
            let _ = super::send(daemon, TOP | id, super::CLOSE, &[]);
        }
        _ => {}
    }
    true
}
