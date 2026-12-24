// The streams to the paired computers as JS sees them, one link each [phone-polish D25]: the shared client (D58) over
// the native module's decrypted bytes. The module's own functions act on the focused computer, the one whose screens
// are in front, so a screen inside a session reaches that session's computer; `linkOf` reaches any.
import Link, { type Via } from "../modules/link";
import type { Usage } from "../../app/shared/away";
import { client, type Frame, QUIET_MS } from "../../app/shared/client";
import { PROTO } from "../../app/shared/proto";
import { store } from "../../app/shared/store";

export const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export function toBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export const greeting = () => ({ op: "hello", proto: PROTO, build: Link.build, deflate: Link.deflate });

type Way = { via: Via | null; usage: Usage | null };
const NO_WAY: Way = { via: null, usage: null };
/** How each computer's stream reaches it (null with none), and its relay use this month while its relay is on [D11]. */
export const ways = store<Record<string, Way>>({});
/** Changes the way kept for computer `pk`. */
export const setWay = (pk: string, way: Partial<Way>) => ways.set({ ...ways.get(), [pk]: { ...(ways.get()[pk] ?? NO_WAY), ...way } });

// Any computer's stream ending, with its key; and the focused one's ending or moving, or the focus moving.
const ended = new Set<(pk: string, paused?: number) => void>();
const closed = new Set<(paused?: number) => void>();
const moved = new Set<() => void>();
let focused = "";
// Quiet deadlines belong to individual computers. Waking a healthy link mustn't hide another one's outage.
const hushedOne = new Map<string, number>();
const hushedUntil = (pk: string) => hushedOne.get(pk) ?? 0;
let hushTimer: ReturnType<typeof setTimeout> | undefined;
/** Whether computer `pk` is in such a quiet time: what says "Connecting…" for it waits till it ends. */
export const quietOn = (pk: string) => Date.now() < hushedUntil(pk);
/** Changes as any computer's quiet time starts or ends. */
export const quiet = store(0);
export function hush(pk: string, until = Date.now() + QUIET_MS) {
  hushedOne.set(pk, until);
  changed();
}
/** Told at each change, and again as the next quiet time ends. */
function changed() {
  clearTimeout(hushTimer);
  const now = Date.now();
  const next = Math.min(...[...hushedOne.values()].filter((at) => at > now));
  if (next !== Infinity) hushTimer = setTimeout(changed, next - now);
  quiet.set(quiet.get() + 1);
}

/** What a request whose reply its page couldn't read is answered with: an error and Try again, not a page waiting on. */
const BAD_REPLY = { ok: false, error: "bad_reply", message: "Couldn't read your computer's answer" };
/** A frame that didn't parse or whose handler threw: never fatal. Pushes are recovered by whoever took them (mac.ts). */
function fault(frame: Frame | undefined, error: unknown, reply?: (f: Frame) => void) {
  console.warn("frame fault:", error, frame);
  try {
    reply?.({ re: frame?.re, ...BAD_REPLY });
  } catch (again) {
    console.warn("frame fault, again:", again);
  }
}

function make(pk: string) {
  let live = false;
  // The open stream's number; the native module's events for any other are stale.
  let stream = -1;
  let received = 0;
  let heartbeat = 0;
  /** When a ping last timed out behind an upload still leaving. */
  let uploadedAt = 0;
  let silentRelay = false;
  let checking = false;
  const pending = new Set<number>();
  // The stream the screens show as live: the open one, or the one that ended while hushed until it comes back.
  let shown = -1;
  // The stream signed in on (`settle`), and who waits for one (`ready`).
  let settled = -1;
  const waiters = new Set<(ok: boolean) => void>();
  // Moves on at each connect and close, so an older connect's late result changes nothing.
  let attempt = 0;
  // How many times `close` was called: a flow that saw it change was cancelled.
  let closes = 0;
  let frames: Frame[] = [];
  let waiting: ((f: Frame | null) => void) | null = null;
  let waitingTimer: ReturnType<typeof setTimeout> | undefined;

  // A candidate stream on a better way while it signs in beside the open one (`upgrade`), -1 with none, and who waits
  // for its next frame.
  let probe = -1;
  let probeWaiting: ((f: Frame | null) => void) | null = null;
  const probeWire = client(
    (frame) => (Link.probeWriteBytes ? Link.probeWriteBytes(pk, frame) : Link.probeWrite(pk, toBase64(frame))),
    (frame) => {
      const w = probeWaiting;
      probeWaiting = null;
      w?.(frame);
    },
    fault,
  );

  // Screens whose state lives on the open stream (a terminal's grant and watch): no upgrade while any is open.
  let holds = 0;

  function endProbe() {
    probe = -1;
    probeWire.reset();
    for (const reply of probeWire.drop()) reply({ ok: false, error: "closed" });
    probeWaiting?.(null);
    probeWaiting = null;
  }

  // Once signed in, the computer's pushes go here instead of to `next`.
  let pushes: ((f: Frame) => void) | null = null;

  const wire = client(
    (frame) => (Link.writeBytes ? Link.writeBytes(pk, frame) : Link.write(pk, toBase64(frame))),
    (frame) => {
      const w = waiting;
      waiting = null;
      if (waitingTimer) (clearTimeout(waitingTimer), (waitingTimer = undefined));
      w ? w(frame) : pushes ? pushes(frame) : frames.push(frame);
    },
    fault,
  );

  /** The open stream's requests and frames are done with: each waiting one is told "closed". */
  function forget() {
    wire.reset();
    for (const reply of wire.drop()) reply({ ok: false, error: "closed" });
    frames = [];
    if (waitingTimer) (clearTimeout(waitingTimer), (waitingTimer = undefined));
    waiting?.(null);
    waiting = null;
  }

  function lost(dead = false) {
    // Only losing a signed-in stream starts a quiet time. Failed sign-ins can't renew it.
    if (dead && live && stream === settled && hushedUntil(pk) !== Infinity) hush(pk);
    live = checking = false;
    stream = -1;
    if (!quietOn(pk)) shown = -1;
    forget();
    endProbe();
    setWay(pk, { via: null });
  }

  function tellClosed(paused?: number) {
    for (const f of ended) f(pk, paused);
    if (pk === focused) for (const f of closed) f(paused);
  }

  /**
   * Ends the open stream; given `n`, only if that is still the open one (a superseded attempt never ends a newer).
   * `dead`: a stream found dead, a cut as iOS makes, hushed; never a close of our own (a forget).
   */
  function close(n?: number, dead = false) {
    if (n !== undefined && (n < 0 || n !== stream)) return;
    attempt++;
    closes++;
    const was = live;
    Link.close(pk);
    lost(dead);
    if (!dead) shown = -1;
    // Its native `closed` event is dropped now (the stream's number is gone), so the open stream's end is told here.
    if (was) tellClosed();
  }

  /**
   * Sends a request; `onReply` gets its reply, or `{ok: false, error: "closed" | "timeout"}` if the stream ends or times
   * out in `ms`. Throws when not connected.
   */
  function request(req: object, onReply: (f: Frame) => void, ms = 30_000): number {
    let id = 0;
    const timer = setTimeout(() => {
      const reply = wire.cancel(id);
      reply?.({ ok: false, error: "timeout", message: "Your computer took too long to answer" });
    }, ms);
    try {
      id = wire.ask(req, (reply) => {
        pending.delete(id);
        clearTimeout(timer);
        onReply(reply);
      });
      pending.add(id);
      return id;
    } catch (e) {
      clearTimeout(timer);
      throw e;
    }
  }

  return {
    pk,
    receipts: undefined as string | undefined,
    /** The native module's events for this computer (raw Uint8Array over JSI, or legacy base64). */
    data(n: number, b: Uint8Array | string) {
      const raw = typeof b === "string" ? fromBase64(b) : b;
      if (n === stream) {
        received++;
        if (checking && hushedUntil(pk) !== Infinity) {
          checking = false;
          for (const done of [...waiters]) done(true);
        }
        wire.receive(raw);
      } else if (n === probe) probeWire.receive(raw);
    },
    ended(n: number, paused?: number) {
      if (n === probe) return endProbe();
      if (n !== stream) return;
      lost(paused === undefined);
      tellClosed(paused);
    },
    background(away: boolean) {
      if (away) {
        if (live && stream === settled) hush(pk, Infinity);
      } else if (hushedUntil(pk) === Infinity) hush(pk);
    },
    closeCount: () => closes,
    /** The open stream's number, -1 when none: a flow that saw it change is on another stream, or none. */
    streamNow: () => stream,
    /** A late wake-up starts another route beside this one. Any traffic on this one wins the race. */
    ping(alive: () => void, race?: (silent: () => boolean) => void) {
      if (!live || stream !== settled || (checking && !race)) return;
      const n = stream, mine = ++heartbeat, before = received;
      const current = () => mine === heartbeat && n === stream && hushedUntil(pk) !== Infinity;
      const silent = () => current() && before === received;
      const relay = ways.get()[pk]?.via === "relay";
      // A ping queued behind an upload needs the full timeout even on a healthy relay.
      const timeout = relay && !race && !pending.size ? 4000 + Math.random() * 1000 : 10_000;
      // Whether more than `min` upload bytes left the phone since the last call: the ping only waits behind them. A dead
      // Direct link still puts out up to 28 KB of probes in 10 s.
      const uploading = (min: number) => Promise.resolve(Link.sent?.(pk)).then((n = 0) => n > min, () => false);
      void uploading(0);
      checking = !!race;
      if (race) setTimeout(async () => silent() && !(await uploading(8192)) && silent() && race(silent), 1500);
      try {
        request({ op: "hello", proto: PROTO, build: Link.build, ping: true }, async (r) => {
          if (!current()) return;
          const late = r.error === "timeout" && silent();
          if (late && (await uploading(32_768))) uploadedAt = Date.now();
          // Its last bytes can sit in a slow network, the ping behind them, after all has left the phone: one more heartbeat.
          const alone = late && Date.now() - uploadedAt > 20_000 && silent();
          if (!current()) return;
          checking = false;
          if (r.ok || (r.error === "timeout" && !alone)) {
            alive();
            for (const done of [...waiters]) done(true);
          } else {
            silentRelay = relay && r.error === "timeout";
            close(n, true);
          }
        }, timeout);
      } catch {
        close(n, true);
      }
    },
    /** The stream the screens take as live (`shown`), -1 when none. */
    shownNow: () => shown,
    /** Signed in on the open stream: the screens take it as live, and only now ask on it (a request sent before the
     * sign-in would be read as one, and refused). */
    settle() {
      checking = false;
      shown = settled = stream;
      for (const done of [...waiters]) done(true);
    },
    /** Whether the open stream is signed in, waiting up to `ms` for the sign-in under way; false once that has passed. */
    ready(ms = 10_000): Promise<boolean> {
      if (live && settled === stream && !checking) return Promise.resolve(true);
      return new Promise((resolve) => {
        const done = (ok: boolean) => (clearTimeout(timer), waiters.delete(done), resolve(ok));
        const timer = setTimeout(() => done(false), ms);
        waiters.add(done);
      });
    },
    /** A hushed end shows now; whether there was one. */
    reveal() {
      const was = shown >= 0 && shown !== stream;
      if (was) shown = -1;
      return was;
    },
    /** Keeps the open stream from moving to a better way until the returned release is called [D11]. */
    holdStream() {
      holds++;
      let held = true;
      return () => {
        if (held) holds--;
        held = false;
      };
    },
    /** Where the computer's pushes go from now on, those that came while signing in first; null hands them to `next` again. */
    onPush(f: ((f: Frame) => void) | null) {
      pushes = f;
      if (f) frames.splice(0).forEach(f);
    },
    async connect(mode: Parameters<typeof Link.connect>[0], targets: string[], secret: string | null) {
      const mine = ++attempt;
      const was = live;
      lost();
      // The stream this replaces ends here, as in `close`: its signed-in pushes stop catching the new stream's frames.
      if (was) tellClosed();
      const recover = silentRelay && mode === "device" && quietOn(pk) && hushedUntil(pk) !== Infinity;
      silentRelay = false;
      const r = recover && Link.raceRelay
        ? await Link.connect(mode, pk, targets, secret, true)
        : await Link.connect(mode, pk, targets, secret);
      if (mine !== attempt) return { error: "closed" as const };
      live = r.stream !== undefined;
      stream = r.stream ?? -1;
      setWay(pk, { via: r.via ?? null });
      return r;
    },
    /** A voluntary move waits for idle. A rescue is only allowed while the old route stays silent. */
    idle: () => live && settled === stream && !checking && !holds && !pending.size && probe < 0,
    async upgrade(targets: string[], canMove: () => boolean, rescue = false): Promise<Frame | null> {
      const was = stream;
      const allowed = () => live && stream === was && canMove() && (rescue || (!checking && !pending.size && !holds));
      if (probe >= 0 || !targets.length || !allowed()) return null;
      probe = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const r = await Link.probe(pk, targets);
        if (stream !== was || r.stream === undefined || !allowed()) return null;
        const n = probe = r.stream;
        const u = await Link.key();
        if (probe !== n || !allowed()) return null;
        const answer = new Promise<Frame | null>((done) => (probeWaiting = done));
        timer = setTimeout(() => probe === n && endProbe(), 8000);
        probeWire.send({ resume: true, u });
        const said = await answer;
        if (said?.signed !== true || said.u !== u || probe !== n || !allowed()) return null;
        const hello = await new Promise<Frame>((done) => {
          probeWire.ask(greeting(), done, 8000);
        });
        if (!hello.ok || probe !== n || !allowed() || !Link.promote(pk)) return null;
        probe = -1;
        probeWire.reset();
        stream = shown = n;
        forget();
        if (pk === focused) for (const f of rescue ? closed : moved) f();
        setWay(pk, { via: r.via ?? null });
        return hello;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
        // A newer connect owns the candidate slot now.
        if (stream === was) {
          endProbe();
          Link.dropProbe(pk);
        }
      }
    },
    /**
     * Direct's targets to this computer [D71]: this phone's public addresses go to it (`direct`), and its answer's
     * candidates come back as `quic:<port>:<ticket>:<pin>@<ip:port>`, dialled from the port they were learned on. None
     * while the stream is held, the relay is off on the computer, or either side has no public address.
     */
    async directTargets(): Promise<string[]> {
      const was = stream;
      if (!live || holds > 0) return [];
      const { port, cands } = await Link.gather();
      if (!cands.length || stream !== was || !live) return [];
      const a = await new Promise<Frame>((done) => void request({ op: "direct", cands }, done));
      const hex = (v: unknown) => typeof v === "string" && /^[0-9a-f]+$/.test(v);
      if (a.ok !== true || !hex(a.ticket) || !hex(a.pin) || !Array.isArray(a.cands)) return [];
      return (a.cands as unknown[]).filter((c): c is string => typeof c === "string" && !c.includes("@")).map((c) => `quic:${port}:${a.ticket}:${a.pin}@${c}`);
    },
    close,
    /** A frame with no reply id (pairing's `sig`; the computer ignores the id the client adds). */
    send: (frame: object) => wire.send(frame),
    request,
    /** A request and its reply, as `request`. */
    ask: (req: object, ms?: number) => new Promise<Frame>((done) => void request(req, done, ms)),
    /** The next frame that isn't a reply, or null once the stream is closed; after `ms` that stream is closed. */
    next(ms = 30_000): Promise<Frame | null> {
      if (frames.length) return Promise.resolve(frames.shift()!);
      if (!live) return Promise.resolve(null);
      if (waitingTimer) (clearTimeout(waitingTimer), (waitingTimer = undefined));
      const n = stream;
      return new Promise((done) => {
        waitingTimer = setTimeout(() => {
          waitingTimer = undefined;
          close(n);
        }, ms);
        waiting = (f) => {
          if (waitingTimer) (clearTimeout(waitingTimer), (waitingTimer = undefined));
          done(f);
        };
      });
    },
  };
}

export type Linked = ReturnType<typeof make>;
const links = new Map<string, Linked>();
/** Computer `pk`'s link, made on first use. */
export function linkOf(pk: string): Linked {
  if (!links.has(pk)) links.set(pk, make(pk));
  return links.get(pk)!;
}
/** Removes a forgotten computer's link entry. */
export const dropLink = (pk: string) => void (links.delete(pk), hushedOne.delete(pk));

Link.addListener("data", ({ b, d, n, mac }) => {
  const payload = d ?? b;
  if (payload !== undefined) links.get(mac)?.data(n, payload);
});
Link.addListener("closed", ({ n, mac, paused }) => links.get(mac)?.ended(n, paused));

/** The key of the focused computer: what keeps one computer's drafts and sends from another's. */
export const macNow = () => focused;
/** Puts computer `pk`'s screens in front: the module's functions act on it from now on, and what lived on the one before is told it ended. */
export function focus(pk: string) {
  if (pk === focused) return;
  const prev = focused;
  focused = pk;
  for (const f of closed) f();
  const all = ways.get();
  if (all[pk] !== all[prev]) ways.set({ ...all });
}

const on = () => linkOf(focused);
/** How the focused computer's stream reaches it, and its relay use [D11]. */
export const way = { get: () => ways.get()[focused] ?? NO_WAY, subscribe: ways.subscribe };
export const streamNow = () => on().streamNow();
/** The focused computer's stream as its screens show it: a hushed end still counts as live. */
export const shownStream = () => on().shownNow();
export const holdStream = () => on().holdStream();
/** A send during silent recovery waits for the new stream, leaving the quiet time in place. */
export function sendOn(shown: boolean) {
  return shown && on().streamNow() >= 0 && on().shownNow() === on().streamNow();
}
export const close = (n?: number) => on().close(n);
export const send = (frame: object) => on().send(frame);
export const request = (req: object, onReply: (f: Frame) => void, ms?: number) => on().request(req, onReply, ms);
export const ask = (req: object, ms?: number) => on().ask(req, ms);

/** Called when the focused stream moves to a better way (`upgrade`): what lived on the old one is gone; returns the unsubscribe. */
export function onMoved(f: () => void) {
  moved.add(f);
  return () => void moved.delete(f);
}

/**
 * Called when the focused stream ends, with until when the relay paused it (unix s; 0: no date) if it did, and when
 * the focus moves to another computer; returns the unsubscribe.
 */
export function onClosed(f: (paused?: number) => void) {
  closed.add(f);
  return () => void closed.delete(f);
}

/** Called when any computer's stream ends, with its key; returns the unsubscribe. */
export function onEnded(f: (pk: string, paused?: number) => void) {
  ended.add(f);
  return () => void ended.delete(f);
}
