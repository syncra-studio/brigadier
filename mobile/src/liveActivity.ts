// One Live Activity card per Mac listing its running chats, most urgent first. The Mac makes it
// (crates/daemon/src/remote/activity.rs) and tells it here (`{"card": …}`), shown and updated here while the app is
// open; the Mac pushes the same card while the phone is locked.
import { AppState, Platform } from "react-native";
import { store } from "../../app/shared/store";
import Notify, { type LiveActivityState } from "../modules/notify";
import { computers } from "./mac/mac";
import { clearActivitySent, forgetPush, registerActivity, unregisterActivity } from "./push";

const ENABLED_KEY = "live-activities";
const DISMISSED_KEY = "live-activities-dismissed";

function readEnabled(): boolean {
  try {
    const v = localStorage.getItem(ENABLED_KEY);
    return v === null ? true : v === "1";
  } catch {
    return true;
  }
}

export const liveActivitiesEnabled = store<boolean>(readEnabled());

/** Each Mac's card as it made it: what it shows, the turns running (`id:sent`), and once none runs, the seconds it stays up. */
type Made = { cs: LiveActivityState; running: string[]; end?: number };
const made = new Map<string, Made>();
/** Each Mac's card as shown: its activity, what it shows, its push token. */
const cards = new Map<string, { id: string; sig: string; token: string }>();
/** The turns running when the user swiped a Mac's card away: it stays away until another starts. */
const dismissed = new Map<string, string[]>(readDismissed());
let chain: Promise<void> = Promise.resolve();
let initialized = false;
let syncTimer: ReturnType<typeof setTimeout> | null = null;

const supported = () => Platform.OS === "ios" && (Notify.liveActivitySupported?.() ?? false);

function readDismissed(): [string, string[]][] {
  try {
    const parsed = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "{}");
    return Object.entries(parsed ?? {}).filter((e): e is [string, string[]] => Array.isArray(e[1]));
  } catch {
    return [];
  }
}

function saveDismissed() {
  try {
    if (dismissed.size === 0) localStorage.removeItem(DISMISSED_KEY);
    else localStorage.setItem(DISMISSED_KEY, JSON.stringify(Object.fromEntries(dismissed)));
  } catch {}
}

function setDismissed(mac: string, stamps: string[] | null) {
  if (stamps) dismissed.set(mac, stamps);
  else if (!dismissed.delete(mac)) return;
  saveDismissed();
}

function enqueue(work: () => Promise<void>) {
  chain = chain.then(work, work).catch((e) => console.warn("liveActivity:", e));
}

function scheduleSync(ms = 120) {
  if (!initialized || syncTimer !== null) return;
  syncTimer = setTimeout(() => {
    syncTimer = null;
    enqueue(sync);
  }, ms);
}

export function setLiveActivitiesEnabled(on: boolean) {
  liveActivitiesEnabled.set(on);
  try {
    localStorage.setItem(ENABLED_KEY, on ? "1" : "0");
  } catch {}
  if (!on) {
    enqueue(async () => {
      cards.clear();
      await Notify.liveActivityEnd?.("*", null, "immediate");
      for (const pk of Object.keys(computers.get())) void unregisterActivity(pk);
    });
  } else {
    scheduleSync();
  }
}

/** Computer `mac` told its card (mac.ts). */
export function onCard(mac: string, card: Made) {
  made.set(mac, card);
  scheduleSync();
}

const runningOn = (mac: string) => made.get(mac)?.running ?? [];

/** The user took the Mac's card away: it stays away until another turn starts there. */
function wasDismissed(mac: string) {
  cards.delete(mac);
  setDismissed(mac, runningOn(mac));
  void unregisterActivity(mac);
}

/** The Mac's card `id` took no update: swiped away, or ended, it is let go; still up, it is tried again next time. */
function notUpdated(mac: string, id: string) {
  const state = (Notify.liveActivityList?.() ?? []).find((a) => a.id === id)?.activityState;
  if (state === "dismissed") wasDismissed(mac);
  else if (state !== "active" && state !== "stale") (cards.delete(mac), void unregisterActivity(mac));
}

async function sync() {
  if (Platform.OS !== "ios") return;
  if (!liveActivitiesEnabled.get() || !supported()) {
    if (cards.size) {
      cards.clear();
      await Notify.liveActivityEnd?.("*", null, "immediate");
    }
    return;
  }
  const all = computers.get();
  for (const mac of [...cards.keys()]) {
    if (all[mac]) continue;
    cards.delete(mac);
    await Notify.liveActivityEnd?.(mac, null, "immediate");
  }
  // One Mac's card failing never holds up another's.
  for (const [mac, comp] of Object.entries(all)) {
    const card = made.get(mac);
    if (comp.ready && card) await show(mac, card).catch((e) => console.warn("liveActivity:", e));
  }
}

async function show(mac: string, { cs, running, end }: Made) {
  const had = cards.get(mac);
  if (end !== undefined) {
    setDismissed(mac, null);
    if (!had) return;
    cards.delete(mac);
    await Notify.liveActivityEnd?.(mac, cs, end > 0 ? `after:${end}` : "immediate");
    void unregisterActivity(mac);
    return;
  }
  const sig = JSON.stringify(cs);
  if (had) {
    if (had.sig === sig) return;
    if (await Notify.liveActivityUpdate?.(mac, cs)) had.sig = sig;
    else notUpdated(mac, had.id);
    return;
  }
  // ActivityKit starts a card only while the app is in front.
  if (AppState.currentState === "background") return;
  const gone = dismissed.get(mac);
  if (gone && running.every((t) => gone.includes(t))) return;
  setDismissed(mac, null);
  const res = await Notify.liveActivityStart?.(mac, cs);
  if (!res) return;
  // Its token may have come before this answer, while no card was set to take it.
  const token = res.token || (Notify.liveActivityList?.() ?? []).find((a) => a.id === res.id)?.token || "";
  cards.set(mac, { id: res.id, sig, token });
  if (token) void registerActivity(mac, token);
}

/** On launch and each return to the app: takes up the cards still up, and notes those swiped away meanwhile. */
async function adopt() {
  if (Platform.OS !== "ios") return;
  const list = Notify.liveActivityList?.() ?? [];
  if (!liveActivitiesEnabled.get()) {
    cards.clear();
    if (list.length) await Notify.liveActivityEnd?.("*", null, "immediate");
    return;
  }
  const live = list.filter((a) => a.activityState === "active" || a.activityState === "stale");
  for (const [mac, card] of [...cards]) {
    if (live.some((a) => a.id === card.id)) continue;
    if (list.some((a) => a.id === card.id && a.activityState === "dismissed")) wasDismissed(mac);
    else (cards.delete(mac), void unregisterActivity(mac));
  }
  for (const act of live) {
    const card = cards.get(act.mac);
    if (!card) cards.set(act.mac, { id: act.id, sig: "", token: act.token });
    else if (card.id === act.id && act.token) card.token = act.token;
    if (act.token) void registerActivity(act.mac, act.token, true);
  }
}

export async function syncLiveActivityTokens(pk: string) {
  if (Platform.OS !== "ios") return;
  clearActivitySent(pk);
  if (!liveActivitiesEnabled.get()) {
    void unregisterActivity(pk);
    return;
  }
  const card = cards.get(pk);
  if (card?.token) void registerActivity(pk, card.token);
  scheduleSync();
}

export function forgetLiveActivity(pk: string) {
  made.delete(pk);
  forgetPush(pk);
  setDismissed(pk, null);
  enqueue(async () => {
    cards.delete(pk);
    await Notify.liveActivityEnd?.(pk, null, "immediate");
  });
}

export function initLiveActivity(): () => void {
  if (Platform.OS !== "ios" || initialized) return () => {};
  initialized = true;
  const unsubComputers = computers.subscribe(() => scheduleSync());
  const tokenSub = Notify.addListener("liveActivityToken", (e) => {
    const card = cards.get(e.mac);
    if (card?.id !== e.id) return;
    card.token = e.token;
    if (liveActivitiesEnabled.get()) void registerActivity(e.mac, e.token);
  });
  const stateSub = Notify.addListener("liveActivityState", (e) => {
    if ((e.state !== "ended" && e.state !== "dismissed") || cards.get(e.mac)?.id !== e.id) return;
    if (e.state === "dismissed") wasDismissed(e.mac);
    else (cards.delete(e.mac), void unregisterActivity(e.mac));
    scheduleSync();
  });
  const appSub = AppState.addEventListener("change", (state) => {
    if (state === "active") enqueue(async () => { await adopt(); await sync(); });
  });
  enqueue(async () => { await adopt(); await sync(); });
  return () => {
    initialized = false;
    if (syncTimer !== null) (clearTimeout(syncTimer), (syncTimer = null));
    unsubComputers();
    tokenSub.remove();
    stateSub.remove();
    appSub.remove();
  };
}
