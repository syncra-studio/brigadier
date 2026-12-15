import { hex, unb64, unb64url, utf8 } from "./wire";

// Apple Root CA - G3's public key (SPKI), from https://www.apple.com/certificateauthority/AppleRootCA-G3.cer. Everything
// a purchase says is believed only through a chain of signatures that ends at this key, so no secret of the owner's is needed.
const ROOT = "MHYwEAYHKoZIzj0CAQYFK4EEACIDYgAEmOkvPUBypO2TInKBExzdEJXxxaNOcdwUFtkO5aYFKndke19OONO7HES1f/UftjJiXcnphFtPME8RWgD9WFgMpfUPLE0HRxN12peXl28xXO0rnXsgO9i5VNlemaQ6UQox";
const BUNDLE = "sh.brigadier.mobile";
const PRODUCT = "sh.brigadier.mobile.unlimited.monthly";
// Apple's own marks, as DER object ids: 1.2.840.113635.100.6.11.1 on the certificate that signs the App Store's
// purchases, 1.2.840.113635.100.6.2.1 on the one that issues it. Apple's root signs other things too.
const SIGNS_PURCHASES = "2a864886f76364060b01";
const ISSUES = "2a864886f76364060201";

/** One signed state of a subscription: `plan` is the same across its renewals, `id` this period's. Unix s; `signed` in ms. */
export type Purchase = { plan: string; id: string; expires: number; signed: number; revoked: boolean };

type Der = { tag: number; at: number; from: number; to: number };

function der(b: Uint8Array, at: number, end: number): Der {
  let from = at + 2;
  let size = b[at + 1];
  if (size & 0x80) {
    const n = size & 0x7f;
    if (n < 1 || n > 3) throw new Error("der");
    size = 0;
    for (let i = 0; i < n; i++) size = size * 256 + b[from++];
  }
  if (!(from + size <= end)) throw new Error("der");
  return { tag: b[at], at, from, to: from + size };
}

function inside(b: Uint8Array, d: Der) {
  const all: Der[] = [];
  for (let at = d.from; at < d.to; at = all[all.length - 1].to) all.push(der(b, at, d.to));
  return all;
}

// UTCTime ("YYMMDDHHMMSSZ") or GeneralizedTime (a four-digit year); NaN for anything else.
function time(b: Uint8Array, d: Der) {
  const text = String.fromCharCode(...b.subarray(d.from, d.to));
  const full = d.tag === 0x17 ? (text < "50" ? "20" : "19") + text : text;
  return Date.parse(full.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"));
}

function certificate(text: string) {
  const b = unb64(text);
  const [body, , sig] = inside(b, der(b, 0, b.length));
  // Without the optional version: serial, algorithm, issuer, validity, subject, key, then the extensions.
  const parts = inside(b, body).filter((d) => d.tag !== 0xa0);
  const [from, to] = inside(b, parts[3]).map((d) => time(b, d));
  const extensions = parts.find((d) => d.tag === 0xa3);
  // The signature's two numbers, each at P-384's 48 bytes, as WebCrypto takes them.
  const raw = new Uint8Array(96);
  inside(b, der(b, sig.from + 1, sig.to)).forEach((d, i) => {
    const n = b.subarray(Math.max(d.from, d.to - 48), d.to);
    raw.set(n, 48 * i + 48 - n.length);
  });
  return {
    body: b.subarray(body.at, body.to),
    key: b.subarray(parts[5].at, parts[5].to),
    sig: raw,
    from,
    to,
    marks: extensions ? inside(b, inside(b, extensions)[0]).map((e) => inside(b, e)[0]).map((id) => hex(b.subarray(id.from, id.to))) : [],
  };
}

async function signs(key: Uint8Array, curve: "P-256" | "P-384", sig: Uint8Array, data: Uint8Array) {
  const k = await crypto.subtle.importKey("spki", key, { name: "ECDSA", namedCurve: curve }, false, ["verify"]);
  return crypto.subtle.verify({ name: "ECDSA", hash: curve === "P-256" ? "SHA-256" : "SHA-384" }, k, sig, data);
}

const json = (part: string) => JSON.parse(new TextDecoder().decode(unb64url(part)));

/**
 * What Apple signed about a purchase of this app's plan, or null when Apple didn't sign it or it is for anything else.
 * Sandbox purchases count: App Review and TestFlight buy there. One made with an Xcode test file doesn't: no Apple chain.
 */
export async function purchase(jws: string): Promise<Purchase | null> {
  try {
    const [head, body, sig, more] = jws.split(".");
    const { alg, x5c } = json(head);
    if (more !== undefined || alg !== "ES256" || x5c?.length !== 3) return null;
    const leaf = certificate(x5c[0]);
    const issuer = certificate(x5c[1]);
    if (!issuer.marks.includes(ISSUES) || !leaf.marks.includes(SIGNS_PURCHASES)) return null;
    if (!(await signs(unb64(ROOT), "P-384", issuer.sig, issuer.body))) return null;
    if (!(await signs(issuer.key, "P-384", leaf.sig, leaf.body))) return null;
    if (!(await signs(leaf.key, "P-256", unb64url(sig), utf8(`${head}.${body}`)))) return null;
    const p = json(body);
    const at = p.signedDate;
    if (![leaf, issuer].every((c) => c.from <= at && at <= c.to) || at > Date.now() + 300_000) return null;
    if (p.bundleId !== BUNDLE || p.productId !== PRODUCT || p.type !== "Auto-Renewable Subscription") return null;
    if (p.environment !== "Production" && p.environment !== "Sandbox") return null;
    if (typeof p.originalTransactionId !== "string" || typeof p.transactionId !== "string" || !Number.isFinite(p.expiresDate)) return null;
    return {
      plan: `${p.environment}:${p.originalTransactionId}`,
      id: p.transactionId,
      expires: Math.floor(p.expiresDate / 1000),
      signed: at,
      revoked: p.revocationDate !== undefined,
    };
  } catch {
    return null;
  }
}

/** The purchase in one of Apple's server notifications, as Apple signed it; undefined when it carries none (a test). */
export function notified(text: string): string | undefined {
  try {
    // Only the purchase inside is acted on, and it has a signature of its own, so this wrapper's isn't checked.
    return json(JSON.parse(text).signedPayload.split(".")[1]).data?.signedTransactionInfo;
  } catch {
    return "";
  }
}
