import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

import { showToast } from "../components/toast";
import { useDaemonProjects, useDaemonSpaces, view } from "../daemon";
import { run } from "../onboarding/api";
import { allTabs, HOME, isHome, pageOf, setTabProfile, setTabUrl, tabsOf } from "../shell/tab-store";
import { spaceToAdd, useSpaceHere } from "../sidebar/here";
import { changeDev, devOf } from "./dev";
import { go } from "./layer";
import { browserPage, closeBrowserPage, pageReady, reopenPage } from "./pages";
import { devToolsChanged } from "./pause";
import { pickOff } from "./pick";
import { prAccessOf } from "./pr-access";

/*
 * The browser's profiles, the old app's browserProfiles [D515]: the list, the default, and which profile each
 * session is on. Rust keeps them (crates/cli/src/browser/profiles.rs); this shows a change at once and takes
 * Rust's answer. A session's new tabs open on its profile, else its parent's (a worker's, a fork's, a side chat's),
 * else its project's own pick, else its space's, else the default; a tab stays on the profile it opened on until the user moves it.
 * Home has no pick of its own: a page there opens on the one last picked for its site (`sites`), else its project's,
 * else its space's, else the default.
 */

/** A profile: its own partition, a colour (`--glyph-1` to `--glyph-8`) and a name whose first letter marks it. */
export type BrowserProfile = { id: string; name: string; hue: number; deleting?: boolean };
type Places = { profiles: BrowserProfile[]; defaultId: string; sessions: Record<string, string>; sites?: Record<string, string> };

/** The colours in the order new profiles take them. */
export const HUES = [6, 4, 1, 5, 2, 3, 7, 8] as const;
/** The colour no profile has yet, else the first. */
export const nextHue = (profiles: readonly BrowserProfile[]): number => HUES.find((hue) => !profiles.some((profile) => profile.hue === hue)) ?? HUES[0];

let places: Places = { profiles: [{ id: "default", name: "Personal", hue: 6 }], defaultId: "default", sessions: {}, sites: {} };
/** Goes up with every change: what a session resolves to is read again. */
let version = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

function land(next: Places): void {
  places = { profiles: next.profiles, defaultId: next.defaultId, sessions: next.sessions, sites: next.sites ?? {} };
  version += 1;
  resolved.clear();
  for (const listener of listeners) listener();
}

const profilesRun = (args: string[], session = "-") => run(["browser", session, "profiles", ...args]).then((reply) => (land(reply as Places), reply));

// A change in one window (Settings or the app) is read again in the other, as its storage event says, and the app's
// tabs on a profile deleted there move off it.
let changeSeq = 0;
const changed = () => localStorage.setItem("profilesChanged", `${Date.now()}-${++changeSeq}`);
addEventListener("storage", (event) => {
  if (event.key !== "profilesChanged") return;
  void profilesRun(["list"]).then(() => {
    for (const id of new Set(browserTabsOn(undefined).map(({ tab }) => tab.profile))) if (id && !known(id)) void moveTabsOff(id);
  });
});

/** Shown at once, then Rust's answer; a refusal says why and reads the list again. */
function change(local: (now: Places) => Places, args: string[], session?: string): Promise<unknown> {
  land(local(places));
  return profilesRun(args, session).then(changed, (error: unknown) => {
    showToast(error instanceof Error ? error.message : String(error), { tone: "error" });
    void profilesRun(["list"]);
  });
}

let loading: Promise<void> | null = null;
/** Read once; a delete a crash cut short finishes then. Resets on transient startup failure so later mounts recover. */
export function loadProfiles(): Promise<void> {
  if (!loading) {
    loading = profilesRun(["list"]).then(
      () => {
        for (const profile of places.profiles) if (profile.deleting) finishDeleting(profile.id).catch((error: unknown) => console.error("finishing a profile's delete failed", error));
      },
      (error: unknown) => {
        loading = null;
        console.error("reading the browser's profiles failed", error);
      },
    );
  }
  return loading;
}

/** The list without those being deleted: one array per list, since a hook's answer is compared by identity. */
const liveLists = new WeakMap<BrowserProfile[], BrowserProfile[]>();
function live(profiles: BrowserProfile[]): BrowserProfile[] {
  let list = liveLists.get(profiles);
  if (!list) liveLists.set(profiles, (list = profiles.filter((profile) => !profile.deleting)));
  return list;
}

export const allProfiles = (): BrowserProfile[] => live(places.profiles);
const defaultOf = (): BrowserProfile => allProfiles().find((profile) => profile.id === places.defaultId) ?? allProfiles()[0]!;
export const known = (id: string | undefined): string | null => (id && allProfiles().some((profile) => profile.id === id) ? id : null);
const nameOf = (id: string): string => allProfiles().find((profile) => profile.id === id)?.name ?? id;

export function useProfiles(): BrowserProfile[] {
  useEffect(() => void loadProfiles(), []);
  return useSyncExternalStore(subscribe, allProfiles);
}
export const useDefaultProfile = (): BrowserProfile => useSyncExternalStore(subscribe, defaultOf);
export const useSessionPicks = (): Record<string, string> => useSyncExternalStore(subscribe, () => places.sessions);

/** Where a page opens, for the profile it gets: its tab, address, space and project. */
type PageSpot = { tab?: string; url?: string; space?: string | null; project?: string | null };

/** The profile a page of `owner` opens on, by Rust (an app page's as Home's), and the site a pick for `url` is kept for; null for none. */
export async function resolveProfile(owner: string, { tab, url, space, project }: PageSpot = {}): Promise<{ profile: string; site: string | null }> {
  const page = pageOf(owner);
  const reply = await run([
    "browser",
    page ? HOME : owner,
    "profiles",
    "resolve",
    ...(tab && !page ? [tab] : []),
    ...(url ? ["--url", url] : []),
    ...(space ? ["--space", space] : []),
    ...(project ? ["--project", project] : []),
  ]);
  return { profile: String(reply.profile), site: typeof reply.site === "string" ? reply.site : null };
}

/** The site a profile picked on `url` is kept for, once read. */
export function useSite(owner: string, url: string): string | null {
  const [found, setFound] = useState<{ url: string; site: string | null } | null>(null);
  useEffect(() => {
    let current = true;
    resolveProfile(owner, { url }).then(({ site }) => current && setFound({ url, site }), () => {});
    return () => {
      current = false;
    };
  }, [owner, url]);
  return found?.url === url ? found.site : null;
}

/** Keeps `profile` for the site of `urlOrSite`: its pages open there where no tab or chat has its own. */
export const pickSiteProfile = (urlOrSite: string, profile: string): Promise<unknown> => change((now) => now, ["site-pick", urlOrSite, profile]);

/** The projects' and spaces' picks, as one string: what a session resolves to is read again when it changes. */
const picksNow = () => JSON.stringify([view.projects?.map((each) => [each.id, each.space, each.browser_profile, each.follows?.browser?.value]), view.spaces?.map((each) => [each.id, each.browser_profile])]);

/** What each session resolves to, by Rust, which walks its parents; read again after every change. */
const resolved = new Map<string, Promise<string>>();
let resolvedFor = "";
function sessionProfile(session: string): Promise<string> {
  const read = () => resolveProfile(session, { space: isHome(session) ? spaceToAdd() : null }).then(({ profile }) => profile, () => defaultOf().id);
  // Home's changes with the space showing and that space's own settings.
  if (isHome(session)) return read();
  const picks = picksNow();
  if (picks !== resolvedFor) resolved.clear();
  resolvedFor = picks;
  let found = resolved.get(session);
  if (!found) resolved.set(session, (found = read()));
  return found;
}

/** The profile a session's new tabs open on; optimistic pick if known, else resolved from Rust or default. Home's is its space's. */
export function useSessionProfile(session: string): string {
  const at = useSyncExternalStore(subscribe, () => version);
  const home = isHome(session);
  useSpaceHere();
  const here = spaceToAdd();
  const space = home ? here : null;
  const { spaces } = useDaemonSpaces();
  const projects = useDaemonProjects();
  const picks = useMemo(picksNow, [spaces, projects]);
  const [shown, setShown] = useState<{ at: number; session: string; id: string } | null>(null);
  useEffect(() => {
    let current = true;
    void sessionProfile(session).then((id) => current && setShown({ at, session, id }));
    return () => {
      current = false;
    };
  }, [session, at, space, picks]);
  return (home ? null : known(places.sessions[session])) ?? known(shown?.session === session ? shown.id : undefined) ?? defaultOf().id;
}

/** The profile tab `id`'s page opens on, from now on its own. Its session's stays unpicked, so its next tab follows the project's or space's then. */
export async function pinTab(owner: string, id: string, { url, space = isHome(owner) ? spaceToAdd() : null, project }: Omit<PageSpot, "tab"> = {}): Promise<string> {
  await loadProfiles();
  const tab = tabsOf(owner).tabs.find((each) => each.id === id);
  const pinned = known(tab?.profile);
  if (pinned) return pinned;
  const { profile } = await resolveProfile(owner, { tab: id, url, space, project });
  // A page that isn't a tab's own, as a mockup's frame, keeps no profile of its own.
  if (!tab) return profile;
  setTabProfile(owner, id, profile);
  return profile;
}

const pickSession = (session: string, profile: string) =>
  change((now) => ({ ...now, sessions: { ...now.sessions, [session]: profile } }), ["session-pick", profile], session);

/**
 * Picks `profile` from the toolbar or a key: the tab in front reopens on it and the session's new tabs follow; other
 * tabs stay. A partition can't change on a live page, so the page is made again at its address; an agent working the
 * tab keeps it and hears of the move (agent.ts). At Home only the tab in front follows, a New tab too. `keyboard`: the
 * page had the keyboard, and keeps it.
 */
export async function switchProfile(owner: string, profile: string, { keyboard = false } = {}): Promise<void> {
  if (!known(profile)) {
    await profilesRun(["list"]).catch(() => {});
    if (!known(profile)) return;
  }
  const { tabs, active } = tabsOf(owner);
  const tab = tabs.find((each) => each.id === active);
  // Resolve the tab's current profile BEFORE pickSession mutates places.sessions[owner].
  const current = tab?.kind === "browser" ? (known(tab.profile) ?? (await sessionProfile(owner))) : null;
  const home = isHome(owner);
  if (!home) void pickSession(owner, profile);
  if (tab?.kind !== "browser" || current === null) {
    // One with its own, as a New tab picked for at Home and moved to a chat, wouldn't follow its chat's.
    if (tab?.kind === "new" && (home || tab.profile)) setTabProfile(owner, tab.id, profile);
    else if (!home && tab?.kind !== "new") showToast(`New tabs in this chat open in ${nameOf(profile)}`);
    return;
  }
  if (current === profile) return;
  pickOff(tab.id);
  profileChanged({ tabId: tab.id, from: current, to: profile, reason: "switched" });
  setTabProfile(owner, tab.id, profile);
  // Its address now, which the tab may not have followed yet (8192: tabs.rs's URL_MAX).
  const access = prAccessOf(tab.id);
  const url = access?.reason === "sign-in" ? access.prUrl : browserPage(tab.id)?.url;
  if (url && /^https?:/i.test(url) && url.length <= 8192 && url !== tab.target) setTabUrl(owner, tab.id, url);
  reopenPage(tab.id, keyboard);
}

/** Moves one browser tab to `profile` (without changing its session's default profile) and reopens it at `url`. */
export async function reopenTabOnProfile(owner: string, tabId: string, profile: string, url?: string): Promise<void> {
  if (!known(profile)) {
    await profilesRun(["list"]).catch(() => {});
    if (!known(profile)) return;
  }
  const tab = tabsOf(owner).tabs.find((each) => each.id === tabId);
  if (tab?.kind !== "browser") return;
  const current = known(tab.profile);
  if (current !== profile) {
    pickOff(tab.id);
    if (current) profileChanged({ tabId: tab.id, from: current, to: profile, reason: "switched" });
    setTabProfile(owner, tab.id, profile);
  }
  if (url && /^https?:/i.test(url) && url.length <= 8192 && url !== tab.target) setTabUrl(owner, tab.id, url);
  reopenPage(tab.id, false);
}

export function createProfile(name: string, hue: number): Promise<string> {
  return profilesRun(["create", name.trim(), "--hue", String(hue)]).then((reply) => (changed(), String(reply.profile)));
}

export const renameProfile = (id: string, name: string) =>
  change((now) => ({ ...now, profiles: now.profiles.map((each) => (each.id === id ? { ...each, name: name.trim() } : each)) }), ["rename", id, name.trim()]);
export const recolourProfile = (id: string, hue: number) =>
  change((now) => ({ ...now, profiles: now.profiles.map((each) => (each.id === id ? { ...each, hue } : each)) }), ["recolour", id, String(hue)]);
export const makeDefaultProfile = (id: string) => change((now) => ({ ...now, defaultId: id }), ["make-default", id]);

/** Moves a profile to `to` among the live ones, as the list shows them. */
export function moveProfile(id: string, to: number): void {
  const target = allProfiles()[to];
  if (!target) return;
  const at = places.profiles.indexOf(target);
  if (at < 0) return;
  change((now) => {
    const moved = now.profiles.find((each) => each.id === id);
    if (!moved) return now;
    const rest = now.profiles.filter((each) => each !== moved);
    rest.splice(Math.min(at, rest.length), 0, moved);
    return { ...now, profiles: rest };
  }, ["move", id, String(at)]);
}

/** The sessions on `id`: those that picked it or have a tab open on it, and still exist. */
export const sessionsOn = (id: string, picks: Record<string, string>, sessions: ReadonlySet<string>): number =>
  new Set([...Object.keys(picks).filter((session) => picks[session] === id), ...browserTabsOn(id).map(({ owner }) => owner)].filter((session) => sessions.has(session))).size;

/** The browser tabs on `id`, or on any profile. */
const browserTabsOn = (id: string | undefined) => allTabs().filter(({ tab }) => tab.kind === "browser" && (id === undefined || tab.profile === id));
/** The open tabs on `id`. */
export const tabsOn = (id: string): number => browserTabsOn(id).length;

/** A profile's cookies went: its open pages show that at once, signed out. */
export function reloadProfileTabs(id: string): void {
  for (const { tab } of browserTabsOn(id)) if (pageReady(tab.id)) go(tab.id, "reload");
}

/** Whether a profile can be deleted: not the last one, nor the default, which can only be cleared. */
export const canDelete = (id: string): boolean => allProfiles().length > 1 && id !== places.defaultId;

/** A tab an agent may be working was moved to another profile. Said once per tab, before its page goes. */
type ProfileChange = { tabId: string; from: string; to: string; reason: "switched" | "deleted" };
const profileChangeListeners = new Set<(change: ProfileChange) => void>();

/** For the agent's side of the browser: its refs and page state don't survive the move. */
export function onProfileChanged(listener: (change: ProfileChange) => void): () => void {
  profileChangeListeners.add(listener);
  return () => profileChangeListeners.delete(listener);
}

function profileChanged(change: ProfileChange): void {
  // DevTools closes while its page is still here: the page's own word of it comes too late. A pause stays until Continue.
  if (devOf(change.tabId).devtools) flushSync(() => changeDev(change.tabId, { devtools: false }));
  devToolsChanged(change.tabId, false);
  for (const listener of profileChangeListeners) listener(change);
}

/** Main clears what Chromium holds, then Rust drops the entry and the profile's own folder. */
async function finishDeleting(id: string): Promise<void> {
  await window.brigadierShell.profiles("remove", { profile: id });
  await profilesRun(["forget", id]);
}

/**
 * Deletes a profile. Rust marks it deleting and drops every pick of it, so nothing new opens on it and a crash
 * from here on still finishes. Then its tabs move to what their session gets now and their pages close: one in front
 * opens again at once, one behind when it's shown, its old title (which may name the account) gone.
 */
export async function deleteProfile(id: string): Promise<void> {
  if (!canDelete(id)) return;
  await profilesRun(["delete-mark", id]);
  changed();
  await moveTabsOff(id);
  await finishDeleting(id);
  changed();
}

async function moveTabsOff(id: string): Promise<void> {
  const space = spaceToAdd();
  const moves = browserTabsOn(id).map(async ({ owner, tab }) => {
    const to = await resolveProfile(owner, { url: tab.target, space: isHome(owner) ? space : null }).then(({ profile }) => profile, () => defaultOf().id);
    // Closed or switched meanwhile.
    if (!browserTabsOn(id).some((each) => each.tab.id === tab.id)) return;
    profileChanged({ tabId: tab.id, from: id, to, reason: "deleted" });
    setTabProfile(owner, tab.id, to);
    closeBrowserPage(tab.id);
  });
  await Promise.all(moves);
}

/** What a profile holds, by its session's own store. */
export type ProfileCounts = { signIns: number };
export const profileCounts = (id: string): Promise<ProfileCounts> => window.brigadierShell.profiles("counts", { profile: id }) as Promise<ProfileCounts>;

/** A local dev site opened anyway, kept by Rust until Clear browsing data (main's browser/localCerts.ts) [D725]. */
export function trustLocalCert({ profile, host }: { profile: string; host: string }): void {
  run(["browser", "-", "certs", "trust", host, "--profile", profile]).catch((error: unknown) => {
    console.warn("Could not keep a local site's certificate choice:", host, error);
  });
}

/** What main saw of a profile's cookies and sites (browserClearData.ts), dated in Rust for Clear's time ranges. */
export function recordDates({ profile, ...seen }: { profile: string; cookies: unknown[]; sites: unknown[] }): void {
  run(["browser", "-", "dates", "record", JSON.stringify(seen), "--profile", profile]).catch(() => {
    // A profile on its way out refuses: what it saw goes with it.
  });
}
