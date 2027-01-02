// The user's own sign-ins on a page, for Brigadier Vault to offer to save. The guest preload (guestPasswords.ts) reports
// what the user signs in with and whether the page has a password box; this judges whether the sign-in worked and tells
// the app's page, without the password (app/ui/src/browser/login-offers.ts). The password stays here, in memory, until
// the user answers, the offer runs out or the tab's page goes. Nothing logs one.
import { randomUUID } from "node:crypto";

import type { WebContents, WebFrameMain } from "electron";

import { handleFromApp } from "./appPage";
import { profileOfStorage } from "./profiles";

/** A sign-in is judged by the next this long: a page without its password box means it worked. */
const ATTEMPT_MS = 30_000;
const NAME_STEP_MS = 5 * 60_000;
const OFFER_MS = 5 * 60_000;

type Login = { site: string; username: string; password: string };
type Offer = Login & { drop: () => void };
type Attempt = Login & { at: number };

const offers = new Map<string, Offer>();

/** The site a password belongs to: its origin, for http (the preload catches it only on localhost) and https only. */
function loginSite(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

/** Only whether the key shows for a login box in a frame: the credential store says which frames a login fills. */
function near(a: string, b: string): boolean {
  const [one, other] = [a, b].map((origin) => origin.replace(/^https?:\/\/(www\.)?/, "")) as [string, string];
  return one === other || one.endsWith(`.${other}`) || other.endsWith(`.${one}`);
}

/** Tells the app's page what a guest has a box for, in any frame a fill reaches: a login, an address or a card. */
function tellTakes(guest: WebContents): void {
  const from = guest.id;
  const frames = { login: new Set<WebFrameMain>(), address: new Set<WebFrameMain>(), card: new Set<WebFrameMain>() };
  let told = "";
  const tell = () => {
    const takes = Object.entries(frames).flatMap(([kind, having]) => {
      for (const frame of having) if (frame.isDestroyed()) having.delete(frame);
      return having.size > 0 ? [kind] : [];
    });
    const host = guest.hostWebContents;
    if (told === takes.join() || !host || host.isDestroyed()) return;
    told = takes.join();
    host.send("brigadier:guest-login", { from, takes });
  };
  const heard = (kind: keyof typeof frames, frame: WebFrameMain | null, takes: boolean) => {
    if (frame && takes) frames[kind].add(frame);
    else if (frame) frames[kind].delete(frame);
  };
  guest.ipc.on("brigadier:guest-takes-login", (event, takes: boolean) => {
    const frame = event.senderFrame;
    heard("login", frame, takes && frame !== null && (frame === guest.mainFrame || near(frame.origin, guest.mainFrame.origin)));
    tell();
  });
  // A payment provider's frame is another site's, and its card boxes are filled all the same (browserFillSecret.ts).
  guest.ipc.on("brigadier:guest-takes-form", (event, takes: string[]) => {
    heard("address", event.senderFrame, takes.includes("address"));
    heard("card", event.senderFrame, takes.includes("card"));
    tell();
  });
  guest.on("did-navigate", () => {
    for (const having of Object.values(frames)) having.clear();
    tell();
  });
}

/** Watches a tab's guest for the user's sign-ins. */
export function installGuestLogins(guest: WebContents): void {
  tellTakes(guest);
  // An agent's temporary profile lives in memory only, so it has no folder: its sign-ins are never offered.
  if (!profileOfStorage(guest.session.storagePath ?? null)) return;
  const from = guest.id;
  const siteNow = () => loginSite(guest.mainFrame.url);
  let attempt: Attempt | null = null;
  let judging: ReturnType<typeof setTimeout> | undefined;
  let name: { site: string; username: string; at: number } | null = null;
  let newDocument = false;
  let offered: (Offer & { at: number }) | null = null;

  const endAttempt = () => {
    clearTimeout(judging);
    attempt = null;
  };
  const offer = (login: Attempt) => {
    const host = guest.hostWebContents;
    if (!host) return;
    offered?.drop();
    const offerId = randomUUID();
    const tell = (details: object) => { if (!host.isDestroyed()) host.send("brigadier:guest-login", { from, offerId, ...details }); };
    const drop = () => {
      clearTimeout(timer);
      if (offers.delete(offerId)) tell({ gone: true });
      if (offered === made) offered = null;
    };
    const timer = setTimeout(drop, OFFER_MS);
    const made = { ...login, drop };
    offered = made;
    offers.set(offerId, made);
    tell({ site: login.site, username: login.username });
  };

  guest.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) newDocument = true;
  });
  guest.ipc.on("brigadier:guest-login-attempt", (event, caught: { username: string; password: string }) => {
    const site = siteNow();
    if (event.senderFrame !== guest.mainFrame || !site || !caught.password) return;
    const step = name?.site === site && Date.now() - name.at < NAME_STEP_MS ? name.username : "";
    endAttempt();
    attempt = { site, username: caught.username || step, password: caught.password, at: Date.now() };
    judging = setTimeout(endAttempt, ATTEMPT_MS);
    newDocument = false;
  });
  guest.ipc.on("brigadier:guest-login-name", (event, username: string) => {
    const site = siteNow();
    if (event.senderFrame === guest.mainFrame && site) name = { site, username, at: Date.now() };
  });
  guest.ipc.on("brigadier:guest-login-fields", (event, hasPassword: boolean) => {
    if (event.senderFrame !== guest.mainFrame) return;
    // A form that only hid while it was sent is back: that sign-in failed after all.
    if (hasPassword && offered && Date.now() - offered.at < ATTEMPT_MS) offered.drop();
    if (!attempt) return;
    // The page came back with its password box: that sign-in failed.
    if (hasPassword && !newDocument) return;
    const login = attempt;
    endAttempt();
    if (!hasPassword) offer(login);
  });
  guest.once("destroyed", () => {
    endAttempt();
    name = null;
    offered?.drop();
  });
}

/** `claim` hands the app's page an offer's login for its one call to Rust; `dismiss` forgets it. */
export function installBrowserLogins(): void {
  handleFromApp("brigadier:logins", (_event, op: string, { offerId }: { offerId: string }) => {
    const offer = offers.get(offerId);
    if (op === "claim") return offer ? { site: offer.site, username: offer.username, password: offer.password } : null;
    if (op === "dismiss") return offer?.drop();
    throw new Error(`No password operation ${op}`);
  });
}
