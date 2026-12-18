import { type Env, unb64, utf8 } from "./wire";

// Shown only where the phone's extension doesn't run; app/shared/away.ts's pushWords(false).fallback (the relay
// doesn't know the computer's system), copied as the relay imports nothing.
const FALLBACK = "Your computer needs you";
const TOPIC = "sh.brigadier.mobile";
// APNs' limit on a notification's payload.
const MAX = 4096;
// Apple wants a provider token renewed no more often than every 20 minutes and at least every 60.
const RENEW_MS = 40 * 60_000;

type Phase = "working" | "needs" | "done" | "error";

// The phone's one card per computer: every running chat as a row (crates/daemon/src/remote/activity.rs).
export type ActivityPush = {
  event: "update" | "end";
  ts: number;
  dismiss?: number;
  cs: {
    state: Phase;
    working: number;
    needs: number;
    more: number;
    rows: { id: string; project: string; icon: string; logo?: string; title: string; mark: string }[];
  };
};

// A logo file's name the card reads (mobile/src/lists/logos.ts): a plain id, no path; any other is left off.
const LOGO = /^[A-Za-z0-9_-]{1,64}$/;
const PHASES = new Set(["working", "needs", "done", "error"]);
// A row's one mark, as the app shows it ("" none).
const MARKS = new Set(["working", "approval", "question", "failed", "limit", "unread", ""]);
const count = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 999;
const time = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 0;
const text = (s: unknown, max: number) => typeof s === "string" && s.length <= max;

// A computer's `{"t":"activity",...}`, kept to the fields the card reads, or null.
export function parseActivity(p: Record<string, unknown>): ActivityPush | null {
  if (p.t !== "activity" || typeof p.token !== "string" || !/^[0-9a-f]{64,512}$/.test(p.token)) return null;
  if (p.event !== "update" && p.event !== "end") return null;
  if (!time(p.ts) || (p.ts as number) <= 0 || (p.dismiss !== undefined && !time(p.dismiss))) return null;
  const cs = p.cs as Record<string, unknown> | null | undefined;
  if (!cs || typeof cs !== "object" || !PHASES.has(cs.state as string) || !count(cs.working) || !count(cs.needs) || !count(cs.more)) return null;
  if (!Array.isArray(cs.rows) || cs.rows.length > 4) return null;
  const rows: ActivityPush["cs"]["rows"] = [];
  for (const r of cs.rows as Record<string, unknown>[]) {
    if (!r || typeof r !== "object" || typeof r.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(r.id)) return null;
    if (!text(r.project, 64) || !text(r.icon, 64) || !text(r.title, 120) || !MARKS.has(r.mark as string)) return null;
    rows.push({ id: r.id, project: r.project as string, icon: r.icon as string, ...(typeof r.logo === "string" && LOGO.test(r.logo) ? { logo: r.logo } : {}), title: r.title as string, mark: r.mark as string });
  }
  return {
    event: p.event,
    ts: p.ts as number,
    ...(p.dismiss !== undefined ? { dismiss: p.dismiss as number } : {}),
    cs: { state: cs.state as Phase, working: cs.working as number, needs: cs.needs as number, more: cs.more as number, rows },
  };
}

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

/** APNs' answer for one push: its status, and on a refusal the `reason` its JSON body gives, which says whether the token is dead. */
export type Pushed = { status: number; reason?: string };

async function postApns(env: Env, device: string, headers: Record<string, string>, payload: object): Promise<Pushed> {
  const body = JSON.stringify(payload);
  if (utf8(body).length > MAX) return { status: 413 };
  const r = await fetch(`${env.APNS_URL ?? "https://api.push.apple.com"}/3/device/${device}`, {
    method: "POST",
    headers: { authorization: `bearer ${await token(env)}`, ...headers },
    body,
  });
  if (r.status === 200) {
    await r.body?.cancel();
    return { status: 200 };
  }
  const said = (await r.json().catch(() => null)) as { reason?: unknown } | null;
  return typeof said?.reason === "string" && /^[A-Za-z]{1,64}$/.test(said.reason) ? { status: r.status, reason: said.reason } : { status: r.status };
}

// One sealed notification to APNs, kept nowhere: the extension replaces the fixed text with what `e` opens to.
// APNs' answer, or 413 when it wouldn't fit.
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
