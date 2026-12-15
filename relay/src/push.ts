import { type Env, unb64, utf8 } from "./wire";

// Shown only where the phone's extension doesn't run; app/shared/away.ts's pushWords(false).fallback (the relay
// doesn't know the computer's system), copied as the relay imports nothing.
const FALLBACK = "Your computer needs you";
const TOPIC = "sh.brigadier.mobile";
// APNs' limit on a notification's payload.
const MAX = 4096;
// Apple wants a provider token renewed no more often than every 20 minutes and at least every 60.
const RENEW_MS = 40 * 60_000;

export type ActivityPush = {
  event: "update" | "end";
  ts: number;
  dismiss?: number;
  cs: {
    state: "working" | "needs" | "done" | "error";
    detail: string;
    startedAt: number;
    pendingCount: number;
    title?: string;
  };
};

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

// shortcut: kept per isolate, so each isolate signs its own; keep one in a Durable Object if APNs answers TooManyProviderTokenUpdates.
let held: { jwt: string; at: number } | null = null;

// The APNs provider token: ES256 over the key id and team id, signed with the .p8 key (PEM or its bare base64).
async function token(env: Env) {
  if (held && Date.now() - held.at < RENEW_MS) return held.jwt;
  const der = unb64((env.APNS_KEY ?? "").replace(/-----[A-Z ]+-----|\s/g, ""));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const part = (o: object) => b64url(utf8(JSON.stringify(o)));
  const head = `${part({ alg: "ES256", kid: env.APNS_KEY_ID })}.${part({ iss: env.APNS_TEAM_ID, iat: Math.floor(Date.now() / 1000) })}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8(head)));
  held = { jwt: `${head}.${b64url(sig)}`, at: Date.now() };
  return held.jwt;
}

// Whether this deploy can push: until the owner sets the three secrets, push answers "off" (status 0).
export const configured = (env: Env) => Boolean(env.APNS_KEY && env.APNS_KEY_ID && env.APNS_TEAM_ID);

async function postApns(env: Env, device: string, headers: Record<string, string>, payload: object) {
  const body = JSON.stringify(payload);
  if (utf8(body).length > MAX) return 413;
  const r = await fetch(`${env.APNS_URL ?? "https://api.push.apple.com"}/3/device/${device}`, {
    method: "POST",
    headers: { authorization: `bearer ${await token(env)}`, ...headers },
    body,
  });
  await r.body?.cancel();
  return r.status;
}

// One sealed notification to APNs, kept nowhere: the extension replaces the fixed text with what `e` opens to.
// APNs' status, or 413 when it wouldn't fit.
export async function apns(env: Env, device: string, sealed: string, collapse?: string) {
  const expiration = String(Math.floor(Date.now() / 1000) + 86_400);
  const headers: Record<string, string> = {
    "apns-push-type": "alert",
    "apns-topic": TOPIC,
    "apns-priority": "10",
    "apns-expiration": expiration,
  };
  if (collapse) headers["apns-collapse-id"] = collapse;
  return postApns(
    env,
    device,
    headers,
    { aps: { alert: { body: FALLBACK }, "mutable-content": 1, sound: "default" }, e: sealed },
  );
}

// Remote Live Activity content-state update or end via APNs liveactivity push type.
export async function apnsActivity(env: Env, device: string, payload: ActivityPush) {
  const aps: Record<string, unknown> = {
    timestamp: payload.ts,
    event: payload.event,
    "content-state": payload.cs,
  };
  if (payload.event === "update") {
    aps["stale-date"] = payload.ts + 1800;
    aps["relevance-score"] = payload.cs.state === "needs" ? 100 : 75;
  } else if (payload.dismiss !== undefined) {
    aps["dismissal-date"] = payload.dismiss;
  }
  // Always use priority 10 for Live Activity updates (already throttled to 15s on the daemon) so iOS doesn't delay them.
  return postApns(
    env,
    device,
    {
      "apns-push-type": "liveactivity",
      "apns-topic": `${TOPIC}.push-type.liveactivity`,
      "apns-priority": "10",
      "apns-expiration": String(payload.ts + 1800),
    },
    { aps },
  );
}
