// Electron hard-codes session cookies not to persist (shell/browser/net/network_context_service.cc,
// persist_session_cookies = false, with no API or switch), so every "stay signed in until I close the
// browser" sign-in would end at quit. Each session cookie is rewritten with an expiry as it's set: that does
// change the page's own expiry, from none to 400 days, and only for a cookie that had none. Requests and
// document.cookie are the same; cookieStore.get() shows the date. It's what Chrome's "continue where you left
// off" gives users, by a different route.
import { app, type Cookie, type CookiesSetDetails, type Session } from "electron";

const KEEP_SECONDS = 400 * 24 * 60 * 60;

/** A bot check's or rate limit's own session cookies: they end with the run, as a stale one fails the next check. */
export const CHECK_COOKIE = /^(cf_chl_|_cfuvid$|__cfruid$|incap_ses_|nlbi_)/;

/**
 * The address that sets a cookie of `domain`: https, but for one without Secure on this computer or known to come from
 * plain http (`insecure`). Its path goes on its own, as one with a ? or # in it would end an address's.
 */
export function cookieUrl(domain: string, secure: boolean, insecure = false): string {
  const bare = domain.replace(/^\./, "");
  const host = bare.includes(":") && !bare.startsWith("[") ? `[${bare}]` : bare;
  const isLocal = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)$/i.test(host) || host.endsWith(".localhost");
  return `${secure || !(isLocal || insecure) ? "https" : "http"}://${host}/`;
}

/** The arguments that set `cookie` again, to end at `expirationDate`; null if it can't be set from outside. */
function cookieAgain(cookie: Cookie, expirationDate: number): CookiesSetDetails | null {
  if (!cookie.domain) return null;
  const path = cookie.path?.startsWith("/") ? cookie.path : `/${cookie.path ?? ""}`;
  return {
    // Avoid downgrading HTTPS session cookies without the Secure flag to http:// source_scheme under Schemeful SameSite.
    url: cookieUrl(cookie.domain, cookie.secure === true || cookie.sameSite === "no_restriction"),
    name: cookie.name,
    value: cookie.value,
    path,
    ...(cookie.secure === undefined ? {} : { secure: cookie.secure }),
    ...(cookie.httpOnly === undefined ? {} : { httpOnly: cookie.httpOnly }),
    sameSite: cookie.sameSite,
    // A host-only cookie has no Domain attribute, and mustn't gain one.
    ...(cookie.hostOnly ? {} : { domain: cookie.domain }),
    expirationDate,
  };
}

/** A copy asked for and not yet seen landing. `over`: the copy before it, if that landed since it was asked for. */
type Copy = { value: string; expires: number; at: number; over?: Copy };
const STALE_MS = 15_000;

// Chromium caps and rounds expirationDate against its own clock (~400d), so compare within a 5s window.
const isCopy = (copy: Copy | undefined, cookie: Cookie) =>
  !!copy && !cookie.session && copy.value === cookie.value && Math.abs(copy.expires - (cookie.expirationDate ?? 0)) <= 5;

const kept = new Set<Session>();
app.on("before-quit", () => {
  for (const session of kept) void session.cookies.flushStore();
});

export function keepSessionCookies(session: Session): void {
  kept.add(session);
  let flush: ReturnType<typeof setTimeout> | null = null;
  // SQLite commits about every 30 s: flush so that a crash soon after a sign-in or a sign-out keeps it.
  const flushSoon = () => {
    if (flush !== null) return;
    flush = setTimeout(() => {
      flush = null;
      void session.cookies.flushStore();
    }, 2000);
  };
  const onTheirWay = new Map<string, Copy[]>();
  const prune = (now: number) => {
    if (onTheirWay.size < 64) return;
    for (const [key, list] of onTheirWay) {
      const fresh = list.filter((each) => now - each.at < STALE_MS);
      if (fresh.length) onTheirWay.set(key, fresh);
      else onTheirWay.delete(key);
    }
  };
  const drop = (key: string, copy: Copy) => {
    const left = (onTheirWay.get(key) ?? []).filter((each) => each !== copy);
    if (left.length > 0) onTheirWay.set(key, left);
    else onTheirWay.delete(key);
  };
  const setAgain = (key: string, cookie: Cookie, expires: number, over?: Copy) => {
    const details = cookieAgain(cookie, expires);
    if (!details) return;
    const copy: Copy = { value: cookie.value, expires, at: Date.now(), over };
    onTheirWay.set(key, [...(onTheirWay.get(key) ?? []), copy]);
    session.cookies.set(details).catch((error) => {
      drop(key, copy);
      console.warn("Could not keep a session cookie:", cookie.name, cookie.domain, error);
    });
  };
  // Set already expired, it ends only the copy: cookies.remove would take a partitioned cookie of that name too.
  const endCopy = (cookie: Cookie) => {
    const details = cookieAgain(cookie, 1);
    if (details) session.cookies.set(details).catch((error) => console.warn("Could not end a cookie's copy:", cookie.name, cookie.domain, error));
  };

  // Earlier versions kept these for 400 days; none lasts a day by itself.
  void session.cookies.get({}).then((all) => {
    const tomorrow = Date.now() / 1000 + 24 * 60 * 60;
    for (const cookie of all) if (CHECK_COOKIE.test(cookie.name) && (cookie.expirationDate ?? 0) > tomorrow) endCopy(cookie);
  });

  // What each cookie took the place of: an overwrite comes as a removal, then the new cookie, others' between them.
  const overwritten = new Map<string, Cookie>();
  session.cookies.on("changed", (_event, cookie, cause, removed) => {
    flushSoon();
    const now = Date.now();
    prune(now);
    const key = `${cookie.domain}|${cookie.path}|${cookie.name}`;
    const replaced = overwritten.get(key);
    if (removed && cause === "overwrite") overwritten.set(key, cookie);
    else overwritten.delete(key);
    if (removed) return;
    if (cookie.session) {
      if (!CHECK_COOKIE.test(cookie.name)) setAgain(key, cookie, Math.floor(now / 1000) + KEEP_SECONDS);
      return;
    }
    const landed = onTheirWay.get(key)?.find((copy) => isCopy(copy, cookie));
    if (!landed) return;
    drop(key, landed);
    for (const later of onTheirWay.get(key) ?? []) later.over = landed;
    // It should land on the session cookie it copies, on a newer one whose own copy is coming, or on an earlier copy.
    if (replaced && (replaced.session || isCopy(landed.over, replaced))) return;
    // Else the page set a lasting cookie first, which goes back. With nothing there, the page deleted the cookie (a
    // sign-out, which must hold) or it's partitioned, which Electron's Cookie doesn't say: the copy goes.
    if (replaced) setAgain(key, replaced, replaced.expirationDate ?? 0, landed);
    else endCopy(cookie);
  });
}
