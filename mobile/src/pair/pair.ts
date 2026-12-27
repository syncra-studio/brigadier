// Pairing and signing in, as crates/daemon/src/remote/pair.rs has them; the keys never leave the native module.
import Link, { type Mac, type Pass } from "../../modules/link";
import { greeting, linkOf, type Linked, macNow, setWay } from "../link";
import type { Usage } from "../../../app/shared/away";
import { PROTO } from "../../../app/shared/proto";
import { register } from "../push";
import { syncLiveActivityTokens } from "../liveActivity";

export type Problem =
  | "expired" | "reused" | "denied" | "unreachable" | "noOffer" | "wrongCode"
  | "notPaired" | "updatePhone" | "updateMac" | "lost" | "badQr" | "localNetwork" | "keychain";

/** What a Mac's QR holds: `https://brigadier.sh/p#v=1&m=…&s=…&a=…&e=…`, and `&r=<relay>&k=<key>&p=<until>.<sig>` while a relay carries it. */
export type Offer = { mac: string; secret: string; addresses: string[]; expires: number; relay?: Pass };

/** Where a typed code is looked up when no Mac on this Wi-Fi holds it, after the relays the paired Macs name. */
const HOSTED = "wss://relay.brigadier.sh";

/** The relay's phone socket for a pass (relay-wire "A phone's socket"); none once the pass has run out. */
const socket = (p: Pass | undefined) => (p && p.until * 1000 > Date.now() ? [`${p.url.replace(/\/+$/, "")}/v1/phone?key=${p.key}&until=${p.until}&sig=${p.sig}`] : []);

/** The pass's parts, checked before they go into a URL: a relay is ws(s)://, a key 65 bytes, a signature 64. */
function readPass(url: string | undefined, key: string | undefined, pass: string | undefined): Pass | undefined {
  const [until, sig] = (pass ?? "").split(".");
  if (!/^wss?:\/\/[^\s?#]+$/.test(url ?? "") || !/^[A-Za-z0-9_-]{87}$/.test(key ?? "") || !/^[0-9]{1,12}$/.test(until) || !/^[A-Za-z0-9_-]{86}$/.test(sig ?? "")) return undefined;
  return { url: url!, key: key!, until: Number(until), sig };
}

export function readQr(url: string): Offer | null {
  if (!url.startsWith("https://brigadier.sh/p#")) return null;
  const q = new Map(url.slice(url.indexOf("#") + 1).split("&").map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)]));
  const [mac, secret, a, e] = [q.get("m"), q.get("s"), q.get("a"), Number(q.get("e"))];
  // Both keys are 32 bytes, base64url without padding.
  const key = /^[A-Za-z0-9_-]{43}$/;
  // `a` may be empty: a Mac on no network but its relay.
  if (q.get("v") !== "1" || !key.test(mac ?? "") || !key.test(secret ?? "") || a === undefined || !e) return null;
  return { mac: mac!, secret: secret!, addresses: a.split(",").filter(Boolean), expires: e, relay: readPass(q.get("r"), q.get("k"), q.get("p")) };
}

/** The typed code as the Mac derives from it: uppercase, `-` and spaces dropped, I/L as 1 and O as 0; null if it isn't 16 of Crockford's characters. */
export function readCode(typed: string): string | null {
  const code = typed.toUpperCase().replace(/[-\s]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
  return /^[0-9A-HJKMNP-TV-Z]{16}$/.test(code) ? code : null;
}

/**
 * The Mac's way here (`hello`'s, and pushed when it changes): the addresses to try from now on, and no relay pass
 * once the relay isn't its way (one only down for now keeps it) [beat-competitors D128].
 */
export async function keepRoute(pk: string, route: { away?: unknown; addresses?: unknown; relay?: unknown; relay_on?: unknown; usage?: unknown }) {
  // This month's relay use, shown on the Macs list while the relay is on [D11].
  const relayOn = typeof route.relay_on === "boolean" ? route.relay_on : route.away === "hosted";
  setWay(pk, { usage: relayOn && route.usage && typeof route.usage === "object" ? (route.usage as Usage) : null });
  const addresses = Array.isArray(route.addresses) ? route.addresses.filter((a): a is string => typeof a === "string") : null;
  if (addresses) await Link.addresses(pk, addresses);
  // A relay that came back (or was chosen again) while this phone was on the Wi-Fi brings a new pass with it.
  if (typeof route.away === "string" && route.away !== "hosted") await Link.relay(pk, null);
  else if (route.relay && typeof route.relay === "object") await Link.relay(pk, route.relay as Pass);
}

// Each computer's system as its last `hello` said, this run.
const systems = new Map<string, unknown>();
const fast = new Set<string>();
export const fastChats = (pk: string) => fast.has(pk);
const pieced = new Set<string>();
/** Whether the computer sends a streaming row's new words alone when asked (`pieces`). */
export const pieces = (pk: string) => pieced.has(pk);
const fileAnswers = new Set<string>();
/** Whether the computer takes files in an answer from here. */
export const answerFiles = (pk = macNow()) => fileAnswers.has(pk);
export const targets = (mac: Mac) => [...mac.addresses, ...socket(mac.relay)];
/** The computer's OS as its last `hello` said ("macos" | "windows" | "linux"); defaults to "macos" until known. */
export const osOf = (pk = macNow()) => String(systems.get(pk) ?? "macos");
/** Whether the computer (the one signed in to, by default) is a Mac: until its `hello` says, and from a daemon too old to say, yes [D131]. */
export const isMac = (pk = macNow()) => osOf(pk) === "macos";
export const isLinux = (pk = macNow()) => osOf(pk) === "linux";

/**
 * The first request: the version check. A new relay pass replaces the one kept with the Mac; none (its relay socket
 * down for a moment, or turned off) keeps the old one, which then meets an offline relay after the direct paths.
 */
export async function hello(pk: string, verified?: Record<string, any>): Promise<"ok" | Problem> {
  const link = linkOf(pk);
  const n = link.streamNow();
  const r = verified ?? await link.ask(greeting(), 8000);
  if (n < 0 || n !== link.streamNow()) return "lost";
  systems.set(pk, r.os);
  if (r.ok) {
    link.receipts = typeof r.receipts === "string" ? r.receipts : undefined;
    if (r.fastChats === true) fast.add(pk);
    else fast.delete(pk);
    if (r.pieces === true) pieced.add(pk);
    else pieced.delete(pk);
    if (r.answerFiles === true) fileAnswers.add(pk);
    else fileAnswers.delete(pk);
    // A computer that says "removed" when it doesn't know this phone: any other refusal from it is retried [phone-polish D184].
    if (r.removed) localStorage.setItem(`removed:${pk}`, "1");
    else localStorage.removeItem(`removed:${pk}`);
    if (r.relay && !r.route?.relay) await Link.relay(pk, r.relay);
    if (r.route) await keepRoute(pk, r.route);
    if (n !== link.streamNow()) return "lost";
    void register(pk);
    void syncLiveActivityTokens(pk);
    return "ok";
  }
  link.close(n);
  if (r.error === "proto") return PROTO < r.proto_min ? "updatePhone" : "updateMac";
  return "lost";
}

/**
 * The link an attempt is on (none before it has one) and the stream it opened there, -1 before it has one: all it may
 * close; `was`, the link's closes when the attempt took it.
 */
type Own = { link?: Linked; n: number; was?: number };

async function opened(own: Own, mode: "qr" | "code" | "device", mac: string, targets: string[], secret: string | null) {
  own.link = linkOf(mac);
  own.n = -1;
  own.was = own.link.closeCount();
  const r = await own.link.connect(mode, targets, secret);
  own.n = r.stream ?? -1;
  return r;
}

/** `sign`'s signature (null: it has none), or undefined if it was cancelled or the attempt lost its stream meanwhile (a newer one owns it). */
async function signature(own: Own, sign: (mac: string) => Promise<string | null> = Link.sign): Promise<string | null | undefined> {
  const link = own.link!;
  try {
    const sig = await sign(link.pk);
    return own.n === link.streamNow() ? sig : undefined;
  } catch {
    link.close(own.n);
    return undefined;
  }
}

/** A native failure (the stream gone under a write, a Keychain error) ends the attempt as "lost", never stuck. */
async function guarded<T>(f: (own: Own) => Promise<T>): Promise<T | "lost"> {
  const own: Own = { n: -1 };
  try {
    return await f(own);
  } catch {
    own.link?.close(own.n);
    return "lost";
  }
}

type Paired = Mac | Problem | "cancelled";

// The pairing running, which Cancel ends; other computers' links go on beside it.
let pairingOn: Own | null = null;
/** Ends the pairing running, if any, and the stream it has open or is opening. */
export function cancelPairing() {
  pairingOn?.link?.close();
  pairingOn = null;
}

/**
 * Pairs by a scanned offer or a typed code. `onCheck` gets the 6 digits once the Mac is asking; the result is the
 * Mac kept, a problem, or "cancelled" (Face ID was, or `cancelPairing` was called).
 */
export const pair = (how: { offer: Offer } | { code: string }, onCheck: (digits: string) => void) =>
  guarded((own) => {
    pairingOn = own;
    return pairing(own, how, onCheck).finally(() => pairingOn === own && (pairingOn = null));
  });

async function pairing(own: Own, how: { offer: Offer } | { code: string }, onCheck: (digits: string) => void): Promise<Paired> {
  // Cancel moves `pairingOn` on and closes the link the pairing is on; each step after a wait checks it, so a
  // cancelled pairing never goes on to save.
  const cancelled = () => pairingOn !== own || own.link?.closeCount() !== own.was;
  let check: string | undefined;
  let addresses: string[] = [];
  if ("offer" in how) {
    const { mac, secret, expires } = how.offer;
    if (expires * 1000 < Date.now()) return "expired";
    addresses = how.offer.addresses;
    const r = await opened(own, "qr", mac, [...addresses, ...socket(how.offer.relay)], secret);
    if (r.error) return r.error === "closed" ? "cancelled" : r.error === "refused" ? "expired" : "unreachable";
    check = r.check;
  } else {
    const { found, denied } = await Link.browse(3000);
    if (cancelled()) return "cancelled";
    const waiting = found.filter((f) => f.open === "1");
    // A Mac whose message 2 doesn't open holds another code: try the next.
    let refused = false;
    for (const f of waiting) {
      const r = await opened(own, "code", f.pk, [`bonjour:${f.name}`], how.code);
      if (r.error === "closed" || cancelled()) return "cancelled";
      refused ||= r.error === "refused";
      check = r.check;
      if (check) break;
    }
    if (!check) {
      // Away from home: the relays the paired Macs name, then the hosted one.
      const relays = new Set([...(await Link.macs()).flatMap((m) => (m.relay ? [m.relay.url.replace(/\/+$/, "")] : [])), HOSTED]);
      const far = await Link.find([...relays], how.code);
      if (cancelled()) return "cancelled";
      if (!far) return refused ? "wrongCode" : waiting.length ? "unreachable" : denied ? "localNetwork" : "noOffer";
      const r = await opened(own, "code", far.m, socket(readPass(far.url, far.key, `${far.until}.${far.sig}`)), how.code);
      if (r.error) return r.error === "closed" ? "cancelled" : r.error === "refused" ? "wrongCode" : "unreachable";
      check = r.check;
    }
  }
  const link = own.link!;
  const sig = await signature(own);
  if (!sig || cancelled()) return "cancelled";
  link.send({ sig });
  onCheck(check!);
  // The Mac asks its owner for up to 2 minutes.
  const answer = await link.next(150_000);
  if (!answer) return "reused";
  if (answer.paired !== true) return "denied";
  const signed = await link.next();
  if (signed?.signed !== true) return "reused";
  if (cancelled()) return "cancelled";
  const pk = await Link.save(link.pk, signed.name, signed.device, addresses);
  const h = await hello(pk);
  if (h !== "ok") return h;
  return (await Link.macs()).find((m) => m.pk === pk)!;
}

/**
 * Signs in to a paired Mac: found again on Bonjour by its key, else at the addresses kept, else through its relay.
 * `resume` first, then a fresh signature, with no prompt. `seen`: the relay has no Mac now, and last had it then (unix s). `paused`: the relay
 * carries none of its streams until then (0: no date).
 */
/** `live`: false once a newer sign-in or a pairing took over, so this one never opens a stream over theirs. */
export const signIn = (mac: Mac, live = () => true) => guarded((own) => signingIn(own, mac, live));

let looking: ReturnType<typeof Link.browse> | null = null;
/** The computers on this Wi-Fi's Bonjour after 1.5 s: one look shared by every sign-in and upgrade asking meanwhile. */
export const look = () => (looking ??= Link.browse(1500).finally(() => (looking = null)));

async function signingIn(own: Own, mac: Mac, live: () => boolean): Promise<"ok" | Problem | "cancelled" | "limited" | { seen: number } | { paused: number }> {
  // The addresses and pass as the last `hello` or `route` left them, which may be newer than the record shown.
  const kept = (await Link.macs()).find((m) => m.pk === mac.pk) ?? mac;
  if (!live()) return "cancelled";
  // Happy Eyeballs races kept addresses + relay first; only invoke 1.5 s Bonjour browse if kept targets fail.
  let r = await opened(own, "device", mac.pk, targets(kept), null);
  const says = localStorage.getItem(`removed:${mac.pk}`) !== null;
  const gone = (e?: string) => e === "removed" || (e === "refused" && !says);
  let denied = false;
  if (r.stream === undefined && r.error !== "closed" && !gone(r.error) && live()) {
    const res = await look();
    denied = res.denied;
    const here = res.found.filter((f) => f.pk === mac.pk).map((f) => `bonjour:${f.name}`);
    if (here.length && live()) r = await opened(own, "device", mac.pk, here, null);
  }
  const link = own.link!;
  if (r.paused !== undefined) return { paused: r.paused };
  if (r.seen !== undefined) return { seen: r.seen };
  if (r.error === "limited") return "limited";
  if (r.error) return r.error === "closed" ? "cancelled" : gone(r.error) ? "notPaired" : denied && !socket(kept.relay).length ? "localNetwork" : "unreachable";
  const u = await Link.key();
  if (!live() || own.n !== link.streamNow()) return "lost";
  link.send({ resume: true, u });
  let answer = await link.next(8000);
  if (answer?.signed === false) {
    const sig = await signature(own);
    if (!sig) return live() ? "lost" : "cancelled";
    link.send({ sig });
    answer = await link.next(8000);
  }
  // A Mac paired before D20 holds the old U: it signs once more, with Face ID (that key's own lock, the only one left [D40]), and hands that Mac this U.
  if (answer?.signed === false) {
    const sig = await signature(own, Link.signOld);
    if (!sig) return sig === null ? "notPaired" : "cancelled";
    link.send({ sig, u });
    answer = await link.next(8000);
  }
  if (!answer) return "lost";
  if (answer.signed !== true) return "notPaired";
  // A computer from before D20 signs this phone in but keeps the old U, so every action would be refused.
  if (answer.u !== u) return "updateMac";
  if (!live()) return "cancelled";
  return hello(mac.pk);
}
