import { useEffect } from "react";

import { go, guestOf, guestPage, historyOf, loadPage } from "../browser/layer";
import { agentShields } from "../browser/overlay";
import { browserPage, closeBrowserPage, pageReady, useBrowserPage } from "../browser/pages";
import { userUsed } from "../browser/pause";
import { type Peek, peek, peekHost } from "../browser/peek";
import { useDaemonProjects, view } from "../daemon";
import { draftKey, homeProject, setHomeDraft, useHomeDraft } from "../home/start";
import { noteProject, useNoteProject } from "../note/meta";
import { deletedNotes } from "../notes/route";
import { store } from "../onboarding/api";
import { visit } from "../palette/visits";
import { showProject } from "../projects/store";
import { scheduleDraft, type SchedulePlace, schedulePlace } from "../scheduled/route";
import { newId } from "../session/store";
import { isGone } from "../settings-panel/store";
import { settingsPage } from "../settings/pages";
import { capsView, setCapsView, sheet, type Show, useCapsView } from "../settings/plugins-nav";
import { closeSettings, dialog, openSettingsRoute } from "../settings/shell";
import type { SessionRow } from "../sidebar/words";
import { isPrUrl } from "../../../shared/prs";
import { trailBlocked } from "./close-sheets";
import { CHAT, closeTab, frontOwner, isHome, isSame, openFile, openTab, ownerAt, pageAt, readTabsOf, replaceTab, selectTab, setTabProfile, setTabScope, setTabUrl, type Tab, tabAnywhere, type TabKind, userOpened, useStrip } from "./tab-store";

/*
 * The trail Back and Forward walk, one for the whole app [D170 replaced]: every page, chat, tab, page in a browser tab,
 * file in a preview tab, Peek, and Settings' or Extensions' page as they were visited, in order. A new place clears what's
 * ahead. A page in front steps in its own history while that has any, and the trail follows it. Back past the step that
 * opened a tab closes it, and Forward opens it again. A place gone since (a chat deleted, a tab the user closed, a note
 * deleted) is passed over, so no press is dead.
 */

/** Where in a live page's own history a place is: a page made again has another guest, and none of it, but for one an idle tab unloaded, which goes on with the first guest's. */
type Web = { guest: number; at: number };
/**
 * A page, Home's draft on Home, and the tab that had focus where there's a tab bar (none until its tabs are read) with
 * what it showed (`run`: the chat of the run in front on Scheduled, for a tab of its own); then what was over them. `opens`: the user opened its tab in this step.
 */
type Place = {
  hash: string;
  project?: string | null;
  run?: string;
  tab?: string;
  kind?: TabKind;
  target?: string;
  web?: Web;
  /** What Scheduled has open; only a run opened or left is a step of its own. */
  schedule?: SchedulePlace;
  peek?: { from: Peek; url: string };
  settings?: string;
  caps?: { detail: string | null; show: Show; browse: boolean };
  opens?: boolean;
};
type Side = -1 | 1;

/** The kinds whose tab goes from one thing to another in place, each its own step. */
const SHOWN: readonly (TabKind | undefined)[] = ["new", "browser", "file", "note", "run"];
const homeKey = (place: Place) => (place.hash === "" ? draftKey({ project: place.project ?? null }) : "");
const ownerOf = (place: Place): string | null => place.run ?? (place.hash.startsWith("#thread/") ? decodeURIComponent(place.hash.slice("#thread/".length)) : place.hash === "" ? homeKey(place) : pageAt(place.hash) ? ownerAt(place.hash) : null);
const shows = ({ kind, target }: Place) => (SHOWN.includes(kind) ? `${kind} ${target ?? ""}` : "");
const itemOf = ({ schedule }: Place) => schedule?.item ?? "";
const over = ({ peek, settings, caps }: Place) => JSON.stringify([peek?.from.at, settings, caps]);
// A tab not known yet is the same as any: the place is the page until its tabs are read.
const same = (a: Place, b: Place) => a.hash === b.hash && homeKey(a) === homeKey(b) && itemOf(a) === itemOf(b) && over(a) === over(b) && a.peek?.url === b.peek?.url && (a.tab === undefined || b.tab === undefined || (a.tab === b.tab && shows(a) === shows(b)));
/** The browser page a place shows, by its tab's id or Peek's. */
const pageOf = (place: Place): string | undefined => place.peek?.from.id ?? (place.kind === "browser" ? place.tab : undefined);
const urlOf = (place: Place) => place.peek?.url ?? place.target;
/** The same tab, or link in Peek, whatever its page shows. */
const sameFrame = (a: Place, b: Place) => a.hash === b.hash && homeKey(a) === homeKey(b) && a.tab === b.tab && over(a) === over(b);
const sameWeb = (a: Place, b: Place) => a.web !== undefined && a.web.guest === b.web?.guest && a.web.at === b.web.at;

// Long enough to forget a lost one, never so many a long day grows it without end.
const KEPT = 200;
const trail = store<{ places: Place[]; at: number }>({ places: [], at: 0 });
/** Draws again as the trail moves. */
export const useHistory = trail.use;
// The place a step goes to while its page, draft and tab change, which no one move records.
let landing: { place: Place; at: number } | null = null;
const LANDING_MS = 1000;
/** The tabs Back closed, as they were, for Forward. */
const gone = new Map<string, Tab>();
/** The browser tabs that were a New tab, and the page each that is one again came back from: this run of the app's only. */
const fresh = new Set<string>();
const left = new Map<string, string>();
/** Where the app is, as its last render had it. */
let latest: { hash: string; rows: SessionRow[] | undefined } = { hash: "", rows: undefined };

/** The address `id`'s page is at, or goes to; what its tab keeps (tabs.rs's URL_MAX) while it has none to keep. */
function addressOf(id: string, kept: string | undefined): string | undefined {
  const url = browserPage(id)?.url ?? "";
  return /^https?:/i.test(url) && url.length <= 8192 ? url : kept;
}

type Guest = NonNullable<ReturnType<typeof guestPage>> & { canGoToOffset(offset: number): boolean; goToOffset(offset: number): void };
const guestIn = (id: string) => (pageReady(id) ? (guestPage(guestOf(id)) as Guest | undefined) : undefined);
/** Where `id`'s live page is in its own history; none while an agent works it. */
function webOf(id: string): Web | undefined {
  const page = guestIn(id);
  if (!page) return undefined;
  // shortcut: Chromium keeps 50 entries, so past them each new page looks like the last one replaced.
  let at = 0;
  for (const by of [32, 16, 8, 4, 2, 1]) if (page.canGoToOffset(-(at + by))) at += by;
  return { guest: historyOf(id), at };
}

/** Where the app is now. `pending`: its browser page hasn't come to its address yet. A run in front has no tab till its chat's are read. */
function placeNow(): { place: Place; pending: boolean } {
  const { hash } = latest;
  const place: Place = { hash, ...(hash === "" && { project: homeProject() }) };
  const chat = pageAt(hash) && frontOwner(ownerAt(hash));
  const its = chat && !isHome(chat) ? readTabsOf(chat) : undefined;
  if (its && its.active !== CHAT) place.run = chat!;
  const owner = ownerOf(place);
  const tabs = owner === null || its === null ? null : readTabsOf(owner);
  if (tabs) {
    place.tab = tabs.active;
    const tab = tabs.tabs.find((each) => each.id === tabs.active);
    if (tab) place.kind = tab.kind;
    if (tabs.active === CHAT && pageAt(hash) === "scheduled") place.schedule = schedulePlace.get();
    if (tab && SHOWN.includes(tab.kind)) place.target = tab.kind === "browser" ? addressOf(tab.id, tab.target) : tab.target;
  }
  if (dialog.get().open) place.settings = dialog.get().route;
  if (sheet.get().open) place.caps = { detail: sheet.get().detail, show: capsView().show, browse: capsView().add === "catalog" };
  const on = peek.get();
  if (on && !on.closing) place.peek = { from: on, url: on.url };
  const id = pageOf(place);
  const page = id === undefined ? undefined : browserPage(id);
  // Peek goes to its next link only once it knows that one's profile.
  const pending = id !== undefined && (!page || page.suspended === true || page.asked === true || (on !== null && place.peek !== undefined && !on.profile && on.found?.url !== on.url));
  if (place.peek && !pending) place.peek.url = addressOf(id!, place.peek.url)!;
  return { place, pending };
}

/** The trail with `place` at its cursor; places whose spot in the same live page another page took since forget it. */
function commit(places: Place[], at: number, place: Place): void {
  const { web } = place;
  const id = pageOf(place);
  const ahead = web !== undefined && guestIn(id!)?.canGoForward();
  const stale = (each: Place) => web !== undefined && each.web?.guest === web.guest && (each.web.at === web.at ? urlOf(each) !== urlOf(place) : each.web.at > web.at && !ahead);
  trail.set({ places: places.with(at, place).map((each) => (each !== place && stale(each) ? { ...each, web: undefined } : each)), at });
}

function record(place: Place, pending: boolean): void {
  const { places, at } = trail.get();
  const now = places[at];
  const id = pageOf(place);
  if (landing && !same(place, landing.place)) {
    // A page still on its way there keeps the step going.
    if (performance.now() - landing.at < LANDING_MS || (id !== undefined && sameFrame(place, landing.place) && browserPage(id)?.loading)) return;
  }
  landing = null;
  if (id !== undefined && !pending) {
    const web = webOf(id);
    if (web) place.web = web;
  }
  const moved = place.web && now?.web?.guest === place.web.guest ? Math.sign(place.web.at - now.web.at) : 0;
  // Chromium counts a load as there before the page says its address: the one it leaves keeps its own spot till then.
  if (moved && same(now!, place) && browserPage(id!)?.loading) return;
  if (place.kind === "new" && place.tab) fresh.add(place.tab);
  // Peek's page goes on in a tab of its id once it becomes one.
  if (place.peek) userOpened.add(place.peek.from.id);
  const opens = place.tab !== undefined && userOpened.delete(place.tab);
  const kept = (was: Place): Place => ({ ...was, ...place, opens: was.opens || opens });
  if (now && same(now, place)) return commit(places, at, kept(now));
  if (now && sameFrame(now, place)) {
    // The page's own Back or Forward, or the tab's back to its New tab: the cursor follows.
    for (const side of [-1, 1]) {
      for (let near = at + side; places[near] && sameFrame(places[near], place); near += side) {
        const each = places[near];
        const next = near === at + side && ((!each.web && moved === side) || (!place.peek && place.kind !== now.kind));
        // Behind, a spot is still the same entry, whatever its address is now; ahead, a new page may have taken it.
        if (same(each, place) ? sameWeb(each, place) || next : side < 0 && moved < 0 && sameWeb(each, place)) return commit(places, near, kept(each));
      }
    }
    // A redirect, or an address the page changed in place: no step of its own.
    if (id !== undefined && id === pageOf(now) && urlOf(now) !== urlOf(place) && (!now.web || (!pending && (now.web.guest !== place.web?.guest || sameWeb(now, place))))) {
      return commit(places, at, { ...place, opens: now.opens || opens });
    }
    // Back to a page the trail missed: it goes in before those the page came to after it, and is what opened the tab if they were.
    if (moved < 0) {
      let into = at;
      while (into > 0 && sameFrame(places[into - 1]!, place) && places[into - 1]!.web?.guest === place.web!.guest && places[into - 1]!.web!.at > place.web!.at) into--;
      const after = places[into]!;
      return commit(places.toSpliced(into, 1, place, { ...after, opens: false }), into, { ...place, opens: after.opens || opens });
    }
  }
  gone.clear();
  // A New tab that became Agents or a terminal never turns back into one: that step is now theirs.
  const became = now?.kind === "new" && sameFrame(now, place) && !SHOWN.includes(place.kind);
  const next = [...places.slice(0, became ? at : at + 1), { ...place, opens: opens || (became && now.opens) }].slice(-KEPT);
  commit(next, next.length - 1, next.at(-1)!);
}

/** Records where the app is now. ⌘K's composer moves no place: its draft is the space's, under the glass. */
function look(): void {
  if (document.querySelector(".commander-composer")) return;
  const { place, pending } = placeNow();
  record(place, pending);
  // The trail's own place, as a step still on its way shows others.
  const key = keyOf(trail.get().places[trail.get().at]!);
  if (key === visited) return;
  // One with no key counts as leaving, so coming back to the last place is a visit again.
  visited = key;
  if (key !== null) visit(key);
}

/** The place last kept for ⌘K's Recent. */
let visited: string | null = null;
/** `place` by the id ⌘K's result for it has; null for one it lists none for, or whose tabs aren't read yet. */
function keyOf(place: Place): string | null {
  const { peek, settings, caps, hash, tab, kind } = place;
  // Any page of a pull request is it.
  if (peek) return isPrUrl(peek.url) ? `pr:${peek.url.replace(/(\/(?:pull|pull-requests|merge_requests)\/\d+).*$/, "$1")}` : null;
  if (settings !== undefined) return /^providers\/./.test(settings) ? `agent:${decodeURIComponent(settings.slice("providers/".length))}` : `settings:${settingsPage(settings).id}`;
  if (caps) return caps.detail === null ? "page:extensions" : `extension:${caps.detail}`;
  const owner = ownerOf(place);
  if (owner === null || tab === undefined) return null;
  const page = tab === CHAT ? pageAt(hash) : null;
  if (page === "notes") return "page:notes";
  if (page) return place.schedule?.item && place.schedule.item !== scheduleDraft.get().id ? `schedule:${place.schedule.item}` : "page:scheduled";
  // By itself, not its tab, so one closed since is still listed; a note once its project is read.
  const target = kind === "note" ? readTabsOf(owner)?.tabs.find((each) => each.id === tab)?.target : undefined;
  if (kind === "note" && target) return noteProject(target) === undefined ? null : `note:${noteProject(target)}:${target}`;
  if (kind && kind !== "new") return `tab:${owner}:${tab}`;
  return hash === "" ? place.project ? `project:${place.project}` : null : `session:${owner}`;
}
/** Where the user is now, by that id. */
export const keyNow = (): string | null => keyOf(placeNow().place);

/** Records each place the app comes to, once it has settled there, and draws again as the trail changes. */
export function useTrail(hash: string, rows: SessionRow[] | undefined): void {
  latest = { hash, rows };
  useHomeDraft();
  schedulePlace.use();
  useStrip(ownerAt(hash));
  useDaemonProjects();
  peek.use();
  dialog.use();
  sheet.use();
  useCapsView();
  useHistory();
  const now = placeNow();
  const page = useBrowserPage(pageOf(now.place) ?? "");
  const project = useNoteProject(now.place.kind === "note" ? (now.place.target ?? "") : "");
  const key = JSON.stringify([now, page?.ready, page?.canGoBack, page?.canGoForward, project]);
  // A move to another page closes what was over the last one in the same task: one step, not two.
  useEffect(() => {
    const timer = setTimeout(look);
    return () => clearTimeout(timer);
  }, [key]);
}

/** Whether `tab` can show what `place` had in it. */
function fits(tab: Tab, place: Place, tabs: readonly Tab[]): boolean {
  if (tab.kind === place.kind && (!SHOWN.includes(tab.kind) || tab.target === place.target)) return true;
  // An agent has the page: it goes nowhere under it.
  if (tab.kind === "browser" && place.kind === "browser") return addressOf(tab.id, tab.target) === place.target || !agentShields(tab.id);
  if (tab.kind === "browser" && place.kind === "new") return !tab.driver && !agentShields(tab.id);
  if (tab.kind === "new") return place.kind === "browser";
  if (tab.kind !== place.kind) return !SHOWN.includes(tab.kind) && !SHOWN.includes(place.kind);
  return !tabs.some((each) => each !== tab && isSame(each, tab.kind, place.target));
}

function reachable(place: Place): boolean {
  const owner = ownerOf(place);
  if ((place.run || place.hash.startsWith("#thread/")) && latest.rows && !latest.rows.some((row) => row.id === owner)) return false;
  if (isGone(place.hash) || (place.project && view.projects && !view.projects.some((project) => project.id === place.project))) return false;
  if ((place.kind === "note" && place.target && deletedNotes.has(place.target)) || (place.peek && !peekHost.on)) return false;
  const tabs = owner === null ? null : readTabsOf(owner);
  if (!place.tab || place.tab === CHAT || !tabs) return true;
  const tab = tabs.tabs.find((each) => each.id === place.tab);
  if (tab) return fits(tab, place, tabs.tabs);
  const was = gone.get(place.tab);
  return was !== undefined && place.kind !== undefined && !tabs.tabs.some((each) => isSame(each, place.kind!, targetOf(place, was)));
}

/** What a tab Back closed opens on again. */
const targetOf = (place: Place, was: Tab) => (SHOWN.includes(place.kind) ? place.target : was.target);

/** The page in front, by its tab's id or Peek's, where a step can go through its own history: none under a sheet, being sent elsewhere or an agent's. */
function frontPage(): string | undefined {
  const { places, at } = trail.get();
  const now = places[at];
  const id = now && (now.peek || (now.settings === undefined && !now.caps)) ? pageOf(now) : undefined;
  return id !== undefined && !browserPage(id)?.asked && guestIn(id) ? id : undefined;
}
/** Whether `id`'s page last said it goes on `side`, as its toolbar's arrows have it. */
const pageCan = (id: string, side: Side): boolean => (side < 0 ? browserPage(id)?.canGoBack : browserPage(id)?.canGoForward) === true;

/** The nearest place on `side` that's still there, isn't where you are and is `wanted`, past the front page's own history. */
function nextOf(side: Side, wanted = (_place: Place) => true): number | null {
  const { places, at } = trail.get();
  const front = frontPage();
  const guest = front === undefined ? undefined : historyOf(front);
  // The page steps through its own places itself (stepPage): any left here are ones it passes over, as those no one touched.
  const its = (place: Place) => guest !== undefined && place.web?.guest === guest && sameFrame(place, places[at]!);
  for (let each = at + side; each >= 0 && each < places.length; each += side) if (!same(places[each]!, places[at]!) && !its(places[each]!) && wanted(places[each]!) && reachable(places[each]!)) return each;
  return null;
}
/** Whether Back (-1) or Forward (1) has somewhere to go: in the page in front, else along the trail. */
export function canStep(delta: Side): boolean {
  const front = frontPage();
  return (front !== undefined && pageCan(front, delta)) || nextOf(delta) !== null;
}

/** One step Back (-1) or Forward (1) along the trail, for every button, key and swipe that takes one; false when it can't. */
export function stepHistory(delta: Side): boolean {
  if (trailBlocked()) return false;
  look();
  const front = frontPage();
  if (front !== undefined && stepPage(front, delta)) return true;
  const next = nextOf(delta);
  if (next === null) return false;
  land(next);
  return true;
}

/** `id`'s page one step through its own history, which the trail follows as it gets there; false when it has none on that side. */
function stepPage(id: string, delta: Side): boolean {
  const page = guestIn(id);
  // Asked now where it can be: what it last said may be a moment old.
  if (!pageReady(id) || browserPage(id)?.asked || !(page ? (delta < 0 ? page.canGoBack() : page.canGoForward()) : pageCan(id, delta))) return false;
  const { places, at } = trail.get();
  const now = places[at];
  const next = nextOf(delta) ?? -1;
  const to = places[next];
  // Peek's other link, on the same page: its card goes there too.
  if (now?.web && now.peek?.from.id === id && to?.peek && to.web?.guest === now.web.guest && to.web.at === now.web.at + delta) land(next);
  else {
    userUsed(id);
    go(id, delta < 0 ? "back" : "forward");
  }
  return true;
}

/** To the nearest place on `side` whose page is `wanted`, no tab closed on the way; false when there's none. */
export function stepTo(side: Side, wanted: (hash: string) => boolean): boolean {
  look();
  const next = nextOf(side, (place) => wanted(place.hash) && !place.peek && place.settings === undefined && !place.caps);
  if (next === null) return false;
  land(next, false);
  return true;
}

/** To the place at `index`: the tabs opened since close, then Home's draft, its run (the chat itself in front for one of no tab of its own), the tab on its page, the page, and what was over it. */
function land(index: number, close = true): void {
  const { places, at } = trail.get();
  const from = places[at]!;
  let place = places[index]!;
  if (close) for (const each of places.slice(index + 1, at + 1).toReversed()) closeOpened(each, place);
  trail.set({ places, at: index });
  landing = { place, at: performance.now() };
  if (place.hash === "" && homeKey(place) !== draftKey()) setHomeDraft({ project: place.project ?? null });
  // Its project's Home is in that project's space.
  if (place.hash === "" && place.project) showProject(place.project, false);
  if (place.run) userOpened.delete(openTab(ownerAt(place.hash), "run", place.run));
  else if (place.kind === "run" && place.target) selectTab(place.target, CHAT);
  const owner = ownerOf(place);
  if (owner !== null && place.tab && readTabsOf(owner)) {
    place = showTab(owner, place.tab, place, from, index > at);
    trail.set({ places: trail.get().places.with(index, place), at: index });
    landing.place = place;
  }
  const lay = () => (laySheets(place), layPeek(place));
  if (window.location.hash === place.hash) return lay();
  // The sheets close as the page changes, so this one's open after.
  addEventListener("hashchange", lay, { once: true });
  window.location.hash = place.hash;
}

/** Closes the tab the user opened in the step `each`: never a terminal, an agent's, or one still in front at `to`. */
function closeOpened(each: Place, to: Place): void {
  const owner = ownerOf(each);
  const tab = each.opens && owner !== null && each.tab !== to.tab ? readTabsOf(owner)?.tabs.find(({ id }) => id === each.tab) : undefined;
  if (!tab || tab.driver || tab.kind === "terminal") return;
  gone.set(tab.id, tab);
  closeTab(owner!, tab.id);
  closeBrowserPage(tab.id);
}

/** Tab `id` in front with what `place` had in it, opened again if Back closed it. The place it came to: a page elsewhere since stays there. */
function showTab(owner: string, id: string, place: Place, from: Place, forward: boolean): Place {
  const was = gone.get(id);
  if (id === CHAT && place.schedule) schedulePlace.set(place.schedule);
  if (id !== CHAT && was && !readTabsOf(owner)!.tabs.some((tab) => tab.id === id)) reopen(owner, place, was);
  else if (readTabsOf(owner)!.active !== id) selectTab(owner, id);
  const tab = readTabsOf(owner)!.tabs.find((each) => each.id === id);
  if (!tab || !fits(tab, place, [])) return place;
  if (place.kind === "new" && tab.kind === "browser") toNewTab(owner, tab);
  else if (place.kind === "browser" && place.target) {
    if (tab.kind === "new") replaceTab(owner, id, "browser", place.target);
    else if (addressOf(id, tab.target) !== place.target) {
      const here = from.tab === id && from.hash === place.hash && homeKey(from) === homeKey(place);
      if (!here && pageReady(id)) return { ...place, target: addressOf(id, tab.target), web: webOf(id) };
      if (!here || !toWeb(id, place, forward)) {
        // No page of its own to step in: a new one, there.
        setTabUrl(owner, id, place.target);
        closeBrowserPage(id);
      }
    }
  } else if ((place.kind === "file" || place.kind === "note" || place.kind === "run") && tab.target !== place.target) replaceTab(owner, id, place.kind, place.target);
  return place;
}

function reopen(owner: string, place: Place, was: Tab): void {
  const { id, line, scope, profile } = was;
  const target = targetOf(place, was);
  if (place.kind === "file" && target !== undefined) {
    openFile(owner, target, { id, ...(target === was.target && line !== undefined && { line }), preview: was.preview === true && !readTabsOf(owner)!.tabs.some((tab) => tab.preview) });
  } else openTab(owner, place.kind!, target, id);
  // Opened by Forward, in a step the trail has.
  userOpened.delete(id);
  if (profile && (place.kind === "browser" || place.kind === "new")) setTabProfile(owner, id, profile);
  if (scope && place.kind === "review") setTabScope(owner, id, scope);
}

/** Takes `id`'s live page to `place` in its own history, or on to it from the history's end; false when it can't. */
function toWeb(id: string, place: Place, forward: boolean): boolean {
  const page = guestIn(id);
  const now = webOf(id);
  if (!page || !now) return false;
  if (place.web?.guest === now.guest) {
    const by = place.web.at - now.at;
    userUsed(id);
    if (by === -1 && page.canGoBack()) page.goBack();
    else if (by === 1 && page.canGoForward()) page.goForward();
    else if (by !== 0) page.goToOffset(by);
    // Still on its way to the address left.
    else page.stop();
    return true;
  }
  if (!forward || page.canGoForward()) return false;
  userUsed(id);
  loadPage(id, urlOf(place)!);
  return true;
}

/** Settings and Extensions as `place` had them, or closed. */
function laySheets({ settings, caps }: Place): void {
  if (settings !== undefined) return openSettingsRoute(settings);
  if (dialog.get().open) closeSettings();
  if (caps) {
    setCapsView({ show: caps.show, add: caps.browse ? "catalog" : null });
    sheet.set({ open: true, detail: caps.detail });
  } else if (sheet.get().open) sheet.set({ ...sheet.get(), open: false });
}

/** Peek as `place` had it: stepped in its page, on that link, open again, or on its way out. */
function layPeek(place: Place): void {
  const now = peek.get();
  const open = now && !now.closing ? now : null;
  if (!place.peek) return void (open && peek.set({ ...open, closing: true }));
  const { from, url } = place.peek;
  const id = open?.id;
  if (id && open.at === from.at && open.among === from.among && pageReady(id)) {
    if (addressOf(id, open.url) !== url && !toWeb(id, place, true)) loadPage(id, url);
    return;
  }
  const profile = from.profile ?? from.found?.profile;
  // Another link of the page still open is a step in its history; one closed comes back as another, on a page of its own.
  const walked = id !== undefined && toWeb(id, place, false);
  peek.set({ ...from, id: id ?? `t-${newId()}`, url, ...(profile && { found: { url, profile, walked } }) });
}

/** A browser tab is the New tab it was, in its place; `left` keeps its page for Forward. */
function toNewTab(owner: string, tab: Tab): void {
  const url = addressOf(tab.id, tab.target);
  if (url) left.set(tab.id, url);
  replaceTab(owner, tab.id, "new");
  closeBrowserPage(tab.id);
}

/** The place on `side` the trail has for tab `id`, in front, where its page has none: one made again has no history. */
function tabPlace(id: string, side: Side): number | null {
  const { places, at } = trail.get();
  const now = places[at];
  const next = now && (now.peek?.from.id ?? now.tab) === id ? nextOf(side) : null;
  return next !== null && sameFrame(places[next]!, now!) ? next : null;
}

/** Whether a browser tab's own Back goes somewhere: its page's, the trail's in it, else the New tab it started as. */
export function canTabBack(tabId: string, pageCanGoBack: boolean): boolean {
  const tab = tabAnywhere(tabId)?.tab;
  return pageCanGoBack || tabPlace(tabId, -1) !== null || (fresh.has(tabId) && tab?.kind === "browser" && !tab.driver);
}
/** Whether a browser tab's own Forward goes somewhere: its page's, the trail's in it, else from the New tab to the page it left. */
export const canTabForward = (tabId: string, pageCanGoForward: boolean): boolean => pageCanGoForward || tabPlace(tabId, 1) !== null || (left.has(tabId) && tabAnywhere(tabId)?.tab.kind === "new");

/** A browser tab's, or Peek's, own Back (-1) or Forward (1): through its page's history and its New tab, never closing it. */
export function stepTabHistory(owner: string, tabId: string, delta: Side): boolean {
  look();
  if (stepPage(tabId, delta)) return true;
  const next = tabPlace(tabId, delta);
  if (next !== null) return land(next), true;
  if (delta < 0 ? !canTabBack(tabId, false) : !canTabForward(tabId, false)) return false;
  if (delta < 0) toNewTab(owner, tabAnywhere(tabId)!.tab);
  else replaceTab(owner, tabId, "browser", left.get(tabId)!);
  return true;
}
