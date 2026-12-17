// One Live Activity card per Mac listing its running chats, most urgent first. Shown and updated here while the
// app is open; the Mac (crates/daemon/src/remote/activity.rs) builds the same card and pushes it while it's locked.
import { AppState, Platform } from "react-native";
import { isApproval, type Project, type Row } from "../../app/shared/rows";
import { store } from "../../app/shared/store";
import Notify, { type LiveActivityPhase, type LiveActivityRow, type LiveActivityState } from "../modules/notify";
import { computers, shown } from "./mac/mac";
import { clearActivitySent, forgetPush, registerActivity, unregisterActivity } from "./push";

const ENABLED_KEY = "live-activities";
const DISMISSED_KEY = "live-activities-dismissed";
/** The rows a card carries: the lock screen's four; the rest are counted. */
const ROWS = 4;
/** How long a finished or failed chat stays on the card. */
const RECENT_MS = 10 * 60_000;
/** A short wait before ending, so a queued follow-up turn doesn't end the card. */
const IDLE_GRACE_MS = 2_000;

function readEnabled(): boolean {
  try {
    const v = localStorage.getItem(ENABLED_KEY);
    return v === null ? true : v === "1";
  } catch {
    return true;
  }
}

export const liveActivitiesEnabled = store<boolean>(readEnabled());

/** Each Mac's card as shown: its activity, what it shows, its push token. */
const cards = new Map<string, { id: string; sig: string; token: string }>();
/** The turns running when the user swiped a Mac's card away: it stays away until another starts. */
const dismissed = new Map<string, string[]>(readDismissed());
const idleSince = new Map<string, number>();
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

/** Whitespace folded and cut to `max` UTF-16 units with "…", as the Mac cuts it. */
function clip(raw: string, max: number) {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  let cut = clean.slice(0, max - 1);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

function needsDetail(row: Row): string {
  const text = (row as Row & { notice?: { text?: string | null } }).notice?.text?.trim();
  const [empty, prefix] =
    row.state === "waiting_answer"
      ? isApproval(row)
        ? ["Needs approval", "Approve"]
        : ["Waiting for answer", "Question"]
      : row.state === "sign_in"
        ? ["Needs sign-in", "Sign in"]
        : ["Needs you", "Needs you"];
  return text ? clip(`${prefix}: ${text}`, 48) : empty;
}

function workingDetail(row: Row): string {
  if ((row as Row & { notice?: { held?: boolean } }).notice?.held) return "Switching account";
  if (row.switching) return "Switching model";
  if (row.state === "logged" || row.state === "starting") return "Starting";
  if (row.state === "retrying" || row.state === "reconnecting") return "Reconnecting";
  if (row.state === "checking") return "Running checks";
  if (row.state === "limited") return "Waiting for limit";
  return "Working";
}

function errorDetail(row: Row): string {
  if (row.state === "limited") return "Usage limit";
  if (row.state === "out_of_credits") return "Out of credits";
  if (row.state === "interrupted") return "Interrupted";
  if (row.state === "stalled") return "Stalled";
  if (row.state === "stopped") return "Stopped";
  return "Failed";
}

/** A Mac's card: its chats by urgency (needs you, failed, working, just finished), and the turns running. */
function cardOf(rows: Row[], projects: Project[], nowMs: number): { card: LiveActivityState; running: string[] } {
  const listed: { rank: number; updated: number; row: LiveActivityRow }[] = [];
  const running: string[] = [];
  let working = 0;
  let needs = 0;
  for (const row of rows) {
    if (!shown(row)) continue;
    // A turn that failed while open has no end of its own: its last word stands in.
    const finished = row.mark === "amber" && row.finished < row.sent ? (row.updated ?? 0) : row.finished;
    const recent = finished > 0 && nowMs - finished < RECENT_MS;
    let rank: number, state: LiveActivityPhase, detail: string;
    if (row.mark === "needs") [rank, state, detail] = [0, "needs", needsDetail(row)];
    else if (row.mark === "amber") {
      if (!recent) continue;
      [rank, state, detail] = [1, "error", errorDetail(row)];
    } else if (row.mark === "working") [rank, state, detail] = [2, "working", workingDetail(row)];
    else if (recent) [rank, state, detail] = [3, "done", "Done"];
    else continue;
    if (state === "needs") needs++;
    if (state === "working") working++;
    if (rank === 0 || rank === 2) running.push(`${row.id}:${row.sent}`);
    const of = projects.find((p) => p.id === row.project);
    const icon = of?.icon && !of.icon.startsWith("image:") ? of.icon : of?.colour != null ? `tag:${of.colour}` : "";
    const begun = row.sent > 0 && row.sent <= nowMs ? row.sent : Math.min(row.updated || nowMs, nowMs);
    const at = Math.floor(begun / 1000);
    const item: LiveActivityRow = { id: row.id, project: clip(of?.name ?? "", 32), icon, title: clip(row.title ?? "", 48), state, detail, at };
    // A picked image, or none (its folder's): its logo, if kept, is in the shared folder under its id (lists/logos.ts).
    if (of && (!of.icon || of.icon.startsWith("image:"))) item.logo = of.id;
    if (rank === 1 || rank === 3) item.end = Math.max(Math.floor(finished / 1000), at);
    listed.push({ rank, updated: row.updated ?? 0, row: item });
  }
  listed.sort((a, b) => a.rank - b.rank || b.updated - a.updated || (a.row.id < b.row.id ? -1 : 1));
  const top = listed.slice(0, ROWS).map((l) => l.row);
  const state: LiveActivityPhase = needs > 0 ? "needs" : working > 0 ? "working" : top.some((r) => r.state === "error") ? "error" : "done";
  return { card: { state, working, needs, more: Math.max(0, listed.length - ROWS), rows: top }, running };
}

function runningOn(mac: string): string[] {
  const comp = computers.get()[mac];
  return comp ? cardOf(comp.rows, comp.projects, Date.now()).running : [];
}

/** The user took the Mac's card away: it stays away until another turn starts there. */
function wasDismissed(mac: string) {
  cards.delete(mac);
  setDismissed(mac, runningOn(mac));
  void unregisterActivity(mac);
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
  for (const [mac, comp] of Object.entries(all)) {
    if (!comp.ready) continue;
    const { card, running } = cardOf(comp.rows, comp.projects, Date.now());
    const had = cards.get(mac);
    if (!running.length) {
      setDismissed(mac, null);
      if (!had) continue;
      const since = idleSince.get(mac) ?? Date.now();
      idleSince.set(mac, since);
      if (Date.now() - since < IDLE_GRACE_MS) {
        scheduleSync(IDLE_GRACE_MS);
        continue;
      }
      idleSince.delete(mac);
      cards.delete(mac);
      await Notify.liveActivityEnd?.(mac, card, card.state === "error" ? "after:60" : "after:30");
      void unregisterActivity(mac);
      continue;
    }
    idleSince.delete(mac);
    const sig = JSON.stringify(card);
    if (had) {
      if (had.sig === sig) continue;
      if (await Notify.liveActivityUpdate?.(mac, card)) had.sig = sig;
      else wasDismissed(mac);
      continue;
    }
    // ActivityKit starts a card only while the app is in front.
    if (AppState.currentState === "background") continue;
    const gone = dismissed.get(mac);
    if (gone && running.every((t) => gone.includes(t))) continue;
    setDismissed(mac, null);
    const res = await Notify.liveActivityStart?.(mac, card);
    if (!res) continue;
    // Its token may have come before this answer, while no card was set to take it.
    const token = res.token || (Notify.liveActivityList?.() ?? []).find((a) => a.id === res.id)?.token || "";
    cards.set(mac, { id: res.id, sig, token });
    if (token) void registerActivity(mac, token);
  }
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
