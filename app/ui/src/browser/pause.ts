import { useSyncExternalStore } from "react";

import { run } from "../onboarding/api";
import { toArgs } from "../session/queued";
import { newId } from "../session/store";
import { tabAnywhere } from "../shell/tab-store";
import { agentPage } from "./layer";
import { agentShields } from "./overlay";

/**
 * The user's takeover of an agent's browser tab, ported from the old app's agentPause: the user's own input in the
 * tab, its page or its toolbar, pauses the agent working it; Continue hands it back. Kept here, apart from the page,
 * so the page loading again can't undo it. The daemon holds the agent's calls on a paused tab.
 */
/**
 * A page only the user goes through: a sign-in, a captcha or Google's refusal (main's browser/browserSignInRules.ts),
 * or what the agent asked the user to do in its tab (`brigadier browser ask`, its words in `what`).
 */
export type SignInStop = { kind: "signIn" | "captcha" | "rejected" | "ask"; site: string; key: string; window?: boolean; what?: string };
type Asked = SignInStop & { driver: string; used?: boolean };
type Pause = { paused: Record<string, string>; devtools: Record<string, true>; asked: Record<string, Asked> };
let state: Pause = { paused: {}, devtools: {}, asked: {} };
const listeners = new Set<() => void>();
const set = (change: (now: Pause) => Partial<Pause>) => {
  state = { ...state, ...change(state) };
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
export const useAgentPause = (): Pause => useSyncExternalStore(subscribe, () => state);

/** Hears each change of the pauses, with what they were before (the agent's side lets go and takes back its hold). */
export function onPauseChanged(listener: (now: Pause, before: Pause) => void): () => void {
  let before = state;
  return subscribe(() => {
    const was = before;
    before = state;
    listener(state, was);
  });
}

/** The agent working browser tab `id`, with its session; null for the user's own tabs. */
export function driverOf(id: string): { session: string; driver: string } | null {
  const found = tabAnywhere(id);
  return found?.tab.kind === "browser" && found.tab.driver ? { session: found.owner, driver: found.tab.driver } : null;
}

/** Whether an agent is driving browser tab `id`: it has the tab and the user hasn't taken it over. */
export const isDriven = (id: string): boolean => driverOf(id) !== null && !(id in state.paused);

export const isPaused = (id: string): boolean => id in state.paused;

/** Each agent's level ("ask", "auto" or "full") at its latest browser call (hub.rs), for what its tabs see meanwhile. */
const levels = new Map<string, string>();
export const setLevel = (driver: string, level?: unknown) => void (typeof level === "string" ? levels.set(driver, level) : levels.delete(driver));
export const levelOf = (driver = ""): string | undefined => levels.get(driver);

/** DevTools is open on the tab: a call gets `devtools_open` at once, and reads of its activity go on. */
export const devToolsOpen = (id: string): boolean => id in state.devtools;

const tellFailed = (error: unknown) => console.error("telling the daemon about a paused tab failed", error);

const telling = new Map<string, ReturnType<typeof run>>();

/**
 * What the thread's handoff row says (handoff.rs): `{site, reason}` as the tab is handed to the user, `{status, note}`
 * as it comes back. `asked`: the agent needs the user, not the user taking over, so the chat is marked and notifies.
 * None for DevTools opening and shutting, which only holds the agent's calls.
 */
type Handoff = { site: string; reason: string; asked?: true } | { status: "handed_back" | "closed"; note?: string };
const REASONS = { signIn: "Sign in to continue", captcha: "Solve captcha", rejected: "Sign-in refused" };
const reasonOf = (stop: SignInStop) => (stop.kind === "ask" ? stop.what?.trim() || "Your turn" : stop.kind === "signIn" && stop.window ? "Finish sign-in" : REASONS[stop.kind]);
const siteOf = (id: string) => {
  try {
    return new URL(agentPage(id).element?.getURL() ?? "").hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/** Tells the daemon in tab order, even if a close follows a pause before the daemon has answered it. */
function tell(session: string, tab: string, paused: boolean, driver = "", handoff?: Handoff) {
  const send = () => run(["browser", session, "paused", tab, String(paused), driver, ...(handoff ? [JSON.stringify(handoff)] : [])]);
  const before = telling.get(tab);
  const sent = before ? before.then(send, send) : send();
  telling.set(tab, sent);
  const forget = () => { if (telling.get(tab) === sent) telling.delete(tab); };
  void sent.then(forget, forget);
  return sent;
}

/** The user clicked, typed or scrolled in tab `id`, or used its toolbar: an agent's tab pauses. */
export function userUsed(id: string): void {
  const stop = state.asked[id];
  if (stop && !stop.used) set(({ asked }) => ({ asked: { ...asked, [id]: { ...stop, used: true } } }));
  if (isPaused(id)) return;
  const owner = driverOf(id);
  if (!owner) return;
  set(({ paused }) => ({ paused: { ...paused, [id]: owner.session } }));
  tell(owner.session, id, true, "", { site: siteOf(id), reason: "You took over" }).catch(tellFailed);
}

/** The page only the user goes through that tab `id`'s agent stopped at, until Continue. */
export const askedOf = (id: string): Asked | undefined => state.asked[id];

/** The agent working tab `id` stopped at a page only the user goes through (sign-in.ts). */
export function pausedFor(id: string, stop: SignInStop): void {
  if (isPaused(id)) return;
  const owner = driverOf(id);
  if (!owner) return;
  set(({ paused, asked }) => ({ paused: { ...paused, [id]: owner.session }, asked: { ...asked, [id]: { ...stop, driver: owner.driver } } }));
  tell(owner.session, id, true, "", { site: stop.site || siteOf(id), reason: reasonOf(stop), asked: true }).catch(tellFailed);
}

/**
 * DevTools opened or closed on tab `id`. Opening it on an agent's tab counts as taking it over. Closing it resumes
 * nothing: the agent waits for Continue again. The daemon holds a paused tab's calls, so it hears of the pause only
 * while DevTools is shut: while open, the calls come here and are answered.
 */
export function devToolsChanged(id: string, open: boolean): void {
  if (open === devToolsOpen(id)) return;
  const owner = driverOf(id);
  if (open) {
    if (askedOf(id)) userUsed(id);
    const was = isPaused(id);
    set(({ paused, devtools }) => ({ devtools: { ...devtools, [id]: true }, paused: owner ? { ...paused, [id]: owner.session } : paused }));
    if (owner && was) tell(owner.session, id, false).catch(tellFailed);
    return;
  }
  set(({ devtools }) => {
    const { [id]: _gone, ...rest } = devtools;
    return { devtools: rest };
  });
  if (owner && isPaused(id)) tell(owner.session, id, true).catch(tellFailed);
}

/** Draft handoff notes preserved across tab/session switches while a tab is paused. */
const noteDrafts = new Map<string, string>();
export const pauseNoteOf = (id: string): string => noteDrafts.get(id) ?? "";
export const setPauseNote = (id: string, note: string): void => {
  if (note) noteDrafts.set(id, note);
  else noteDrafts.delete(id);
};

/** The browser tabs whose page shows now. */
const showing = new Set<string>();

/** Tab `id`'s page shows over its tab, or stops showing (its tab went behind, closed). */
export function pageShows(id: string, shows: boolean): void {
  if (shows) showing.add(id);
  else showing.delete(id);
  tellSeen(id);
}

type Shell = Window["brigadierShell"] & { tabSeen(guest: number, seen: boolean): void };

/** Tells main whether the user sees tab `id`'s page with no agent's shield over it: only then do its popups show (main's guestPopups.ts). */
export function tellSeen(id: string): void {
  let guest: number;
  try {
    guest = agentPage(id).guest;
  } catch {
    return;
  }
  (window.brigadierShell as Shell).tabSeen(guest, showing.has(id) && !agentShields(id));
}

/**
 * The page of tab `id` heard the user's click, key or scroll. Only a page that shows can be the user's: one behind
 * its tab (an agent's tab the user never opened) hears keys and scrolls meant for the app, which would pause its agent.
 */
export function pageUsed(id: string): void {
  if (showing.has(id) && askedOf(id)) userUsed(id);
}

/**
 * Continue, or Done after the agent stopped for the user: the agent goes on in tab `id`; also when the tab closes.
 * `done`: a call of the agent's waiting on the tab goes on, else it hears either as the user's message, which goes as
 * any follow-up does (sent, or queued and steered in while it works) [D781]. `closedFrom`: the tab closed, and was
 * this agent's; a waiting call hears there's no such tab now, and a message says the user closed it. `note`: the
 * user's words for the agent as they hand it back, which it hears as their message even while a call waits. The
 * thread's handoff row shows the hand-back and the note, so the agent's wake draws no bubble of the user's.
 */
export function handBack(id: string, done = false, closedFrom?: string, note?: string): void {
  const session = state.paused[id];
  if (session === undefined) return;
  noteDrafts.delete(id);
  const driver = closedFrom ?? driverOf(id)?.driver;
  const said = closedFrom === undefined ? note?.trim() : undefined;
  const told = !driver ? null
    : closedFrom !== undefined ? (done && state.asked[id] ? `I closed browser tab ${id} without handing it back, so it's gone. Open another if you still need one.` : null)
    : said || done ? doneWords(id, said) : null;
  set(({ paused, devtools, asked }) => {
    const { [id]: _gone, ...rest } = paused;
    const { [id]: _open, ...shut } = devtools;
    const { [id]: _stop, ...others } = asked;
    return { paused: rest, devtools: shut, asked: others };
  });
  const back: Handoff = { status: closedFrom === undefined ? "handed_back" : "closed", note: said || undefined };
  tell(session, id, false, driver, back).then((reply) => {
    if (!told || !driver || (!said && Number(reply.waiting) > 0)) return;
    const qid = newId();
    const parts = JSON.stringify({ parts: [told], attachmentIds: [], handoff: true });
    return run(driver === session ? ["queue", session, "add", told, "--qid", qid, "--parts", parts] : toArgs(session, driver, told, { qid }, false, parts));
  }).catch(tellFailed);
}

/** What the agent hears when the user hands tab `id` back and no call of its waited, or with a note. */
function doneWords(id: string, note?: string): string {
  const did = { ask: "did what you asked", signIn: "went through the sign-in", captcha: "went through the captcha", rejected: "saw Google refuse the sign-in" };
  const kind = state.asked[id]?.kind;
  const back = kind ? `Done: I ${did[kind]} in browser tab ${id}, and it's yours again. Go on there.` : `I used browser tab ${id} and handed it back to you. Go on there.`;
  return note ? `${back} My note: ${note}` : back;
}
