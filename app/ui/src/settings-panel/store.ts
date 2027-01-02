import { useSyncExternalStore } from "react";

import { showToast } from "../components/toast";
import { view } from "../daemon";
import { errorText, store } from "../onboarding/api";
import { closeSheets } from "../shell/close-sheets";
import { isThere } from "../shell/page-place";
import { spaceOf } from "../sidebar/active";
import { goSpace, setSpaceHere, spaceHere } from "../sidebar/here";
import { cancelDraft, draftSpace } from "../sidebar/spaces";

/*
 * Space, project and the app's own settings, a page in the main area by its own address, as Notes and Scheduled are:
 * `#space/<id>`, a new space's (draftSpace) too, `#project/<id>`, and `#settings/<page>`, Add-ons among them. The window shows the space it's
 * about, so that space's colour is the one on screen. Leaving goes back to what the page was opened over.
 */

/** `id` is a space's or project's, or the app's Settings' route after `#settings/`. */
export type View = { kind: "space" | "project" | "settings"; id: string };

const spaceHash = (id: string) => `#space/${encodeURIComponent(id)}`;
/** The settings page at `hash`, or null on any other. */
export function viewAt(hash: string): View | null {
  const [, kind, id] = /^#(space|project|settings)\/(.+)$/.exec(hash) ?? [];
  return kind ? { kind: kind as View["kind"], id: kind === "settings" ? id! : decodeURIComponent(id!) } : null;
}
/** The app's Settings' route at `hash`, whose list stands in the sidebar; null for any other page, Add-ons too, which has the chats beside it. */
export function listedAt(hash: string): string | null {
  const page = viewAt(hash);
  return page?.kind === "settings" && page.id.split("/")[0] !== "plugins" ? page.id : null;
}
/** Whether `hash` is the settings of a space or project that's no longer there. */
export function isGone(hash: string): boolean {
  const page = viewAt(hash);
  if (!page || page.kind === "settings" || page.id === draftSpace.get()?.id) return false;
  return !(page.kind === "space" ? view.spaces : view.projects)?.some((each) => each.id === page.id);
}
const viewNow = () => viewAt(window.location.hash);
export const isOpen = () => viewNow() !== null;

const onHash = (listener: () => void) => {
  addEventListener("hashchange", listener);
  return () => removeEventListener("hashchange", listener);
};
export function useSettingsView(): View | null {
  return viewAt(useSyncExternalStore(onHash, () => window.location.hash));
}

/** The setting asked for as a page opened. */
export const asked = store<{ name: string } | null>(null);

// Where leaving goes: what was open before any settings; from a page opened after a space's, that space's for a new
// space, and its own space's for a project. The app's own go back to whatever they were opened over, a space's too.
const kept = (key: string) => sessionStorage.getItem(key) ?? localStorage.getItem(key) ?? "";
export let under = kept("settings.under");
export let beneath = kept("settings.beneath");
let over: string | null = null;
/** This window's own while it runs, and the last one's for the next start. */
function keep(): void {
  for (const each of [sessionStorage, localStorage]) (each.setItem("settings.under", under), each.setItem("settings.beneath", beneath));
}
const hashIn = (url: string) => new URL(url).hash;
addEventListener("hashchange", (event) => {
  const [from, hash] = [hashIn(event.oldURL), hashIn(event.newURL)];
  const [was, to, draft] = [viewAt(from), viewAt(hash), draftSpace.get()];
  if (!was) under = from;
  if (to?.kind === "settings") {
    if (was?.kind !== "settings") beneath = from;
  } else if (to && (was?.kind !== "settings" || hash !== beneath)) over = was?.kind !== "space" || was.id === to.id ? null : to.kind === "project" ? spaceHash(spaceOf(to.id) ?? was.id) : to.id === draft?.id ? from : null;
  keep();
  // A new space left by any way out was never made; the app's Settings over it aren't one.
  if (draft && to?.kind !== "settings" && to?.id !== draft.id && spaceHere() === draft.id) cancelDraft();
  // Back and Forward bring only the address: the window goes to the page's space, one still there.
  const now = viewNow();
  const its = now?.kind === "project" ? spaceOf(now.id) : view.spaces?.find((each) => each.id === now?.id)?.id;
  if (!its || its === spaceHere()) return;
  if (now!.kind === "space") goSpace(its);
  else setSpaceHere(its);
});

const go = (hash: string) => void (window.location.hash = hash);

function open(hash: string, space: string | undefined, field: string | undefined): void {
  if (draftSpace.get()) cancelDraft();
  if (space) setSpaceHere(space);
  closeSheets();
  asked.set(field ? { name: field } : null);
  go(hash);
}
/** A space's settings, at `field`. */
export const openSpace = (id: string, field?: string) => open(spaceHash(id), id, field);
/** A project's settings, at `field`; the window goes to its space. */
export const openProject = (id: string, field?: string) => open(`#project/${encodeURIComponent(id)}`, spaceOf(id), field);

/** Out of the settings in front, to `hash`, or from the app's own to what they were opened over; New chat when that's gone. */
function leaveTo(hash: string): void {
  if (viewNow()?.kind === "settings") hash = beneath;
  else if (draftSpace.get()) cancelDraft();
  go(isThere(hash) ? hash : "");
}
export const closePanel = (): void => leaveTo(under);

/** Escape, Cancel: a project's page to its space's where it was opened from there, any other to what was open before. */
export const stepBack = (): void => leaveTo(over ?? under);

/** The window shows `space`: a page about another goes to it. `home` is the space the page's project is in. */
export function follow(space: string, home: string | undefined): void {
  const now = viewNow();
  if (now && !draftSpace.get() && (now.kind === "space" ? now.id : home) !== space) go(spaceHash(space));
}

/** Where a switch to `space` leads: `hash`, its last chat, or its settings while settings show (the app's own stay; Add-ons, with the chats beside it, is left as a page is), that chat then under them. */
export function underSettings(hash: string, space: string): string {
  const now = viewNow();
  if (!now || draftSpace.get() || (now.kind === "settings" && listedAt(window.location.hash) === null)) return hash;
  under = beneath = hash;
  keep();
  return now.kind === "settings" ? window.location.hash : spaceHash(space);
}

/** The project shown went to another space: the window, and the page under it, follow. */
export function movedTo(space: string): void {
  setSpaceHere(space);
  if (over) over = spaceHash(space);
}

type Failure = { why: string; again: () => void };
/** What Rust refused on the page shown, by its setting. */
export const failures = store<Record<string, Failure>>({});

const settle = (key: string, failure?: Failure) => {
  const { [key]: _, ...rest } = failures.get();
  failures.set(failure ? { ...rest, [key]: failure } : rest);
};
export const forgive = (owner: string, field: string) => settle(`${owner}.${field}`);
export const forget = (owner: string) => failures.set(Object.fromEntries(Object.entries(failures.get()).filter(([key]) => !key.startsWith(`${owner}.`))));

/** Saves `field` of `owner` (a space's or project's id): a refusal shows under it, or in a toast once its page is gone. */
export async function attempt(owner: string, name: string, field: string, send: () => Promise<unknown>): Promise<void> {
  const key = `${owner}.${field}`;
  settle(key);
  try {
    await send();
  } catch (cause) {
    const why = errorText(cause);
    if (viewNow()?.id === owner) settle(key, { why, again: () => void attempt(owner, name, field, send) });
    else showToast(`Couldn't save ${name}'s settings: ${why}`, { tone: "error" });
  }
}
