import { notified, purchase } from "./apple";
import { parseActivity, type Pushed } from "./push";
import { type Env, LIMITED, MALFORMED, NOT_ADMITTED, OPEN_PROOF, PASS, PUSH, REFUSED, doorRoom, listed, now, parse, sha256, source, utf8 } from "./wire";

export { Budget } from "./budget";
export { Lookup } from "./lookup";
export { Plans } from "./plans";
export { Quota } from "./quota";
export { Room } from "./room";

const SKEW = 300;

// A socket closed at once with a code the client can read, without waking any room.
function refuse(code: number) {
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  server.close(code, "");
  return new Response(null, { status: 101, webSocket: client });
}

// The room an open is signed for, checked without touching any Durable Object, so a stranger never wakes one.
// `ended`: a pass past its time will do.
async function door(q: URLSearchParams, mac: boolean, ended = false) {
  const time = q.get(mac ? "at" : "until") ?? "";
  if (!/^[0-9]{1,12}$/.test(time)) return null;
  const t = Number(time);
  if (mac ? Math.abs(now() - t) > SKEW : t <= now() && !ended) return null;
  const room = await doorRoom(mac ? OPEN_PROOF : PASS, q.get("key"), t, q.get("sig"));
  const given = q.get("room");
  return given === null || given === room ? room : null;
}

const admitted = (env: Env, room: string) => listed(env.ROOMS, room) || listed(env.ROOMS, "*");

// A request's text, or "" past `max` characters: read no further than that.
async function body(req: Request, max: number) {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of req.body ?? []) {
    text += decoder.decode(chunk, { stream: true });
    if (text.length > max) return "";
  }
  return text;
}

// A push socket's one text (rev 4): `{"t":"push","token","e"}` or `{"t":"activity",...}`, signed with the open by the
// room's key over its SHA-256, so the room wakes only for its own computer. Answered `{"t":"pushed","status","reason"?}`, then closed.
async function pushed(env: Env, q: URLSearchParams, from: string, msg: unknown, ws: WebSocket) {
  const text = typeof msg === "string" && msg.length <= 4096 ? msg : "";
  const at = Number(q.get("at"));
  const room = text && (await doorRoom(PUSH, q.get("key"), at, q.get("sig"), await sha256(utf8(text))));
  if (!room) return ws.close(REFUSED, "");
  if (!admitted(env, room)) return ws.close(NOT_ADMITTED, "");
  const p = parse(text);
  const stub = env.ROOM.get(env.ROOM.idFromName(room));
  const key = q.get("key") ?? "";
  let pushed: Pushed;
  if (p?.t === "activity") {
    const activity = parseActivity(p);
    if (!activity) return ws.close(MALFORMED, "");
    pushed = await stub.activity(from, key, p.token as string, activity).catch(() => ({ status: 502 }));
  } else {
    const collapse = typeof p?.c === "string" && /^[0-9a-f]{1,64}$/.test(p.c) ? p.c : undefined;
    const ok = p?.t === "push" && typeof p.token === "string" && /^[0-9a-f]{64,200}$/.test(p.token) && typeof p.e === "string" && /^[A-Za-z0-9+/=]{1,3000}$/.test(p.e) && (p.c === undefined || collapse !== undefined);
    if (!ok) return ws.close(MALFORMED, "");
    pushed = await stub.push(from, key, p.token as string, p.e as string, collapse).catch(() => ({ status: 502 }));
  }
  ws.send(JSON.stringify({ t: "pushed", ...pushed }));
  ws.close(1000, "");
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const from = source(req.headers.get("CF-Connecting-IP") ?? "");

    const lookup = url.pathname.match(/^\/v1\/lookup\/([0-9a-f]{64})$/);
    if (lookup && req.method === "GET") {
      // Lookups can't be signed, so they are the one way a stranger wakes a Durable Object: kept to 3 a minute.
      if (!(await env.LOOKUPS.limit({ key: from })).success) return new Response(null, { status: 429 });
      const entry = await env.LOOKUP.get(env.LOOKUP.idFromName(lookup[1])).find();
      return entry ? Response.json(entry) : new Response(null, { status: 404 });
    }

    if (url.pathname === "/v1/push") {
      if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
      // The opens limit, 10 a minute per address under a key of push's own; one refused here the computer's gateway sends again after a minute, up to three times.
      if (!(await env.OPENS.limit({ key: `${url.pathname} ${from}` })).success) return refuse(LIMITED);
      const at = url.searchParams.get("at") ?? "";
      if (!/^[0-9]{1,12}$/.test(at) || Math.abs(now() - Number(at)) > SKEW) return new Response(null, { status: 401 });
      const [client, server] = Object.values(new WebSocketPair());
      server.accept();
      let first = true;
      const timer = setTimeout(() => {
        if (first) {
          first = false;
          try {
            server.close(MALFORMED, "");
          } catch {
            // already closed
          }
        }
      }, 10_000);
      server.addEventListener("close", () => clearTimeout(timer));
      server.addEventListener("message", (e) => {
        if (!first) return;
        first = false;
        clearTimeout(timer);
        void pushed(env, url.searchParams, from, e.data, server).catch(() => {
          try {
            server.close(1011, "");
          } catch {
            // already closed
          }
        });
      });
      return new Response(null, { status: 101, webSocket: client });
    }

    // A phone's purchase, as Apple signed it, for the computer whose pass it holds: lifts that computer's limits, or with
    // `off` (the phone forgot the computer) frees its place. It comes straight here since a paused phone can't reach its computer.
    if (url.pathname === "/v1/plan" && req.method === "POST") {
      if (!(await env.OPENS.limit({ key: `${url.pathname} ${from}` })).success) return new Response(null, { status: 429 });
      const off = url.searchParams.has("off");
      const room = await door(url.searchParams, false, off);
      if (!room) return new Response(null, { status: 401 });
      if (!admitted(env, room)) return new Response(null, { status: 403 });
      const p = await purchase(await body(req, 16_384));
      if (!p) return new Response(null, { status: 400 });
      return Response.json(await env.PLANS.get(env.PLANS.idFromName(p.plan)).update(p, room, off));
    }

    // Apple's own word on a renewal, refund or end (App Store Server Notifications V2). Anything but 200 is sent again later.
    if (url.pathname === "/v1/apple" && req.method === "POST") {
      const jws = notified(await body(req, 65_536));
      if (jws === undefined) return new Response(null);
      const p = await purchase(jws);
      if (!p) return new Response(null, { status: 400 });
      await env.PLANS.get(env.PLANS.idFromName(p.plan)).update(p);
      return new Response(null);
    }

    const mac = url.pathname === "/v1/mac";
    if (!mac && url.pathname !== "/v1/phone") return new Response(null, { status: 404 });
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
    // Keep an outer abuse limit too. Anyone can generate keys for many different rooms.
    if (!(await env.FRONT.limit({ key: `${url.pathname} ${from}` })).success) return refuse(LIMITED);
    const room = await door(url.searchParams, mac);
    if (!room) return new Response(null, { status: 401 });
    if (!admitted(env, room)) return refuse(NOT_ADMITTED);
    // Bind retries to the proven room. Phones behind one carrier address can reach different computers.
    if (!(await env.LINKS.limit({ key: `${url.pathname} ${room} ${from}` })).success) return refuse(LIMITED);
    // The room learns its own id from the front, never from the client.
    const inner = new URL(url.pathname, url);
    inner.searchParams.set("room", room);
    return env.ROOM.get(env.ROOM.idFromName(room)).fetch(new Request(inner, req));
  },
} satisfies ExportedHandler<Env>;
