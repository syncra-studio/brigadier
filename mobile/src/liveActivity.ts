import { AppState, Platform } from "react-native";
import { closed } from "../../app/shared/session/actions";
import type { Row } from "../../app/shared/rows";
import { store } from "../../app/shared/store";
import Notify, { type LiveActivityPhase } from "../modules/notify";
import { computers, shown, thread } from "./mac/mac";
import { activityCanPush, clearActivitySent, forgetPush, registerActivity, unregisterActivity } from "./push";

const ENABLED_KEY = "live-activities";
const STARTED_KEY = "live-activities-started";
const DISMISSED_KEY = "live-activities-dismissed";
const MAX_KEPT = 32;

function readSet(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? new Set(parsed.filter((v): v is string => typeof v === "string")) : new Set();
  } catch {
    return new Set();
  }
}

function saveSet(key: string, set: Set<string>) {
  try {
    while (set.size > MAX_KEPT) {
      const first = set.values().next().value;
      if (first === undefined) break;
      set.delete(first);
    }
    if (set.size === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify([...set]));
  } catch {}
}

const started = readSet(STARTED_KEY);
const dismissed = readSet(DISMISSED_KEY);

function addStarted(key: string) {
  if (started.has(key)) return;
  started.add(key);
  saveSet(STARTED_KEY, started);
}

function removeStarted(key: string) {
  if (!started.delete(key)) return;
  saveSet(STARTED_KEY, started);
}

function addDismissed(key: string) {
  removeStarted(key);
  if (dismissed.has(key)) return;
  dismissed.add(key);
  saveSet(DISMISSED_KEY, dismissed);
}

function removeDismissed(key: string) {
  if (!dismissed.delete(key)) return;
  saveSet(DISMISSED_KEY, dismissed);
}

function splitKey(key: string): [string, string] | null {
  const i = key.indexOf("\n");
  return i > 0 && i < key.length - 1 ? [key.slice(0, i), key.slice(i + 1)] : null;
}

function readEnabled(): boolean {
  try {
    const v = localStorage.getItem(ENABLED_KEY);
    return v === null ? true : v === "1";
  } catch {
    return true;
  }
}

export const liveActivitiesEnabled = store<boolean>(readEnabled());

type Active = {
  mac: string;
  row: Row;
  project: string;
  priority: number;
};

type Tracked = {
  mac: string;
  session: string;
  title: string;
  project: string;
  sig: string;
  startedAt: number;
  token: string;
};

const startedAtMap = new Map<string, number>();
let current: Tracked | null = null;
let chain: Promise<void> = Promise.resolve();
let initialized = false;
let syncQueued = false;

const keyOf = (mac: string, session: string) => `${mac}\n${session}`;
const supported = () => Platform.OS === "ios" && (Notify.liveActivitySupported?.() ?? false);

function enqueue(work: () => Promise<void>) {
  chain = chain.then(work, work).catch((e) => console.warn("liveActivity:", e));
}

function scheduleSync() {
  if (!initialized || syncQueued) return;
  syncQueued = true;
  queueMicrotask(() => {
    syncQueued = false;
    enqueue(sync);
  });
}

export function setLiveActivitiesEnabled(on: boolean) {
  liveActivitiesEnabled.set(on);
  try {
    localStorage.setItem(ENABLED_KEY, on ? "1" : "0");
  } catch {}
  if (!on) {
    enqueue(async () => {
      const prev = current;
      current = null;
      startedAtMap.clear();
      started.clear();
      saveSet(STARTED_KEY, started);
      await Notify.liveActivityEnd?.("*", null, "immediate");
      if (prev) void unregisterActivity(prev.mac, prev.session);
      for (const pk of Object.keys(computers.get())) void unregisterActivity(pk, "*");
    });
  } else {
    scheduleSync();
  }
}

function clipDetail(prefix: string, raw: string) {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (!clean) return prefix;
  const full = `${prefix}: ${clean}`;
  return full.length > 56 ? `${full.slice(0, 55)}…` : full;
}

function activeDetail(row: Row): string {
  if (row.mark === "needs") {
    const noticeText = (row as Row & { notice?: { kind?: string; text?: string | null } }).notice?.text?.trim();
    if (row.state === "waiting_answer") {
      if (typeof row.reason === "object" && row.reason !== null && "approval" in row.reason) {
        return noticeText ? clipDetail("Approve", noticeText) : "Needs approval";
      }
      return noticeText ? clipDetail("Question", noticeText) : "Waiting for answer";
    }
    if (row.state === "sign_in") return noticeText ? clipDetail("Sign in", noticeText) : "Needs sign-in";
    return noticeText ? clipDetail("Needs you", noticeText) : "Needs you";
  }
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

function isActiveRow(row: Row | undefined): boolean {
  return !!row && shown(row) && (row.mark === "working" || row.mark === "needs");
}

function pickActive(): { winner: Active | null; pendingCount: number } {
  const all = computers.get();
  const openId = thread.get()?.id;
  const active: Active[] = [];
  for (const [mac, list] of Object.entries(all)) {
    if (!list.ready) continue;
    const liveKeys = new Set<string>();
    for (const row of list.rows) {
      const key = keyOf(mac, row.id);
      if (!isActiveRow(row)) {
        startedAtMap.delete(key);
        continue;
      }
      liveKeys.add(key);
      if (dismissed.has(key)) continue;
      const open = openId === row.id;
      const priority = row.mark === "needs" ? (open ? 0 : 1) : open ? 2 : 3;
      const project = list.projects.find((p) => p.id === row.project)?.name ?? "";
      active.push({ mac, row, project, priority });
    }
    // Once a dismissed session leaves working/needs, allow it to show again next time it works.
    for (const key of [...dismissed]) {
      if (key.startsWith(`${mac}\n`) && !liveKeys.has(key)) removeDismissed(key);
    }
  }
  active.sort((a, b) => a.priority - b.priority || b.row.updated - a.row.updated || a.row.id.localeCompare(b.row.id));
  return { winner: active[0] ?? null, pendingCount: Math.max(0, active.length - 1) };
}

function startedAtFor(mac: string, row: Row): number {
  const key = keyOf(mac, row.id);
  const kept = startedAtMap.get(key);
  if (kept !== undefined) return kept;
  const nowS = Math.floor(Date.now() / 1000);
  const sentS = row.sent > 0 ? Math.floor(row.sent / 1000) : nowS;
  const ts = sentS > 0 && sentS <= nowS && nowS - sentS < 6 * 3600 ? sentS : nowS;
  startedAtMap.set(key, ts);
  return ts;
}

async function endCurrent(reason: "done" | "error" | "immediate", detail: string, policy: string) {
  if (!current) return;
  const prev = current;
  current = null;
  const key = keyOf(prev.mac, prev.session);
  startedAtMap.delete(key);
  removeStarted(key);
  if (policy === "immediate") {
    await Notify.liveActivityEnd?.(prev.session, null, "immediate");
  } else {
    const state: LiveActivityPhase = reason === "error" ? "error" : "done";
    await Notify.liveActivityEnd?.(
      prev.session,
      { state, detail, startedAt: prev.startedAt, pendingCount: 0 },
      policy,
    );
  }
  void unregisterActivity(prev.mac, prev.session);
}

async function endOnBackground() {
  if (Platform.OS !== "ios" || AppState.currentState !== "background") return;
  if (current && !activityCanPush(current.mac, current.session)) {
    await endCurrent("immediate", "Done", "immediate");
  }
  for (const act of Notify.liveActivityList?.() ?? []) {
    if (act.activityState === "ended" || act.activityState === "dismissed") continue;
    if (activityCanPush(act.mac, act.session)) continue;
    const key = keyOf(act.mac, act.session);
    removeStarted(key);
    startedAtMap.delete(key);
    if (current && current.mac === act.mac && current.session === act.session) current = null;
    await Notify.liveActivityEnd?.(act.session, null, "immediate");
    void unregisterActivity(act.mac, act.session);
  }
}

async function sync() {
  if (Platform.OS !== "ios") return;
  if (!liveActivitiesEnabled.get() || !supported()) {
    if (current) await endCurrent("immediate", "Done", "immediate");
    return;
  }
  const all = computers.get();
  const { winner, pendingCount } = pickActive();
  if (!winner) {
    if (!current) return;
    if (all[current.mac] && !all[current.mac]!.ready) return;
    const row = all[current.mac]?.rows.find((r) => r.id === current!.session);
    if (!row || closed(row)) {
      await endCurrent("immediate", "Done", "immediate");
    } else if (row.mark === "amber") {
      await endCurrent("error", errorDetail(row), "after:180");
    } else {
      await endCurrent("done", "Done", "after:90");
    }
    return;
  }

  const { mac, row, project } = winner;
  const title = row.title || "Untitled";
  const state: LiveActivityPhase = row.mark === "needs" ? "needs" : "working";
  const detail = activeDetail(row);
  const startedAt = startedAtFor(mac, row);
  const sig = `${mac}|${row.id}|${project}|${title}|${state}|${detail}|${pendingCount}`;

  if (current && (current.mac !== mac || current.session !== row.id)) {
    const oldRow = all[current.mac]?.rows.find((r) => r.id === current!.session);
    if (!oldRow || closed(oldRow) || oldRow.mark === "working" || oldRow.mark === "needs") {
      await endCurrent("immediate", "Done", "immediate");
    } else if (oldRow.mark === "amber") {
      await endCurrent("error", errorDetail(oldRow), "after:180");
    } else {
      await endCurrent("done", "Done", "after:90");
    }
  }

  if (!current) {
    if (AppState.currentState === "background") return;
    const res = await Notify.liveActivityStart?.(
      { mac, session: row.id, project, title },
      { state, detail, startedAt, pendingCount },
    );
    if (!res) return;
    addStarted(keyOf(mac, row.id));
    current = { mac, session: row.id, title, project, sig, startedAt, token: res.token };
    if (res.token) void registerActivity(mac, row.id, res.token, startedAt);
    return;
  }

  if (current.sig === sig) return;
  const attrsChanged = current.title !== title || current.project !== project;
  if (attrsChanged) {
    if (AppState.currentState === "background") return;
    const res = await Notify.liveActivityStart?.(
      { mac, session: row.id, project, title },
      { state, detail, startedAt, pendingCount },
    );
    if (res) {
      addStarted(keyOf(mac, row.id));
      current = { mac, session: row.id, title, project, sig, startedAt, token: res.token || current.token };
      if (current.token) void registerActivity(mac, row.id, current.token, startedAt);
    }
    return;
  }

  const ok = await Notify.liveActivityUpdate?.(row.id, { state, detail, startedAt, pendingCount });
  if (ok) {
    current.sig = sig;
  } else {
    const prev = current;
    current = null;
    addDismissed(keyOf(prev.mac, prev.session));
    void unregisterActivity(prev.mac, prev.session);
    await sync();
  }
}

async function cleanupStale() {
  if (Platform.OS !== "ios") return;
  const list = Notify.liveActivityList?.() ?? [];
  if (!liveActivitiesEnabled.get()) {
    started.clear();
    saveSet(STARTED_KEY, started);
    if (list.length) await Notify.liveActivityEnd?.("*", null, "immediate");
    return;
  }
  const all = computers.get();
  const alive = new Set<string>();
  const ended = new Set<string>();
  const dismissedNow = new Set<string>();
  for (const act of list) {
    const key = keyOf(act.mac, act.session);
    if (act.activityState === "ended") ended.add(key);
    else if (act.activityState === "dismissed") dismissedNow.add(key);
    else alive.add(key);
  }
  // Any activity we started that disappeared or was dismissed without our ending it was removed by the user.
  for (const key of new Set([...started, ...dismissedNow])) {
    if (alive.has(key)) continue;
    if (ended.has(key)) {
      removeStarted(key);
      continue;
    }
    const pair = splitKey(key);
    const comp = pair ? all[pair[0]] : undefined;
    const row = pair && comp?.ready ? comp.rows.find((r) => r.id === pair[1]) : undefined;
    if (comp?.ready && !isActiveRow(row)) removeStarted(key);
    else addDismissed(key);
    if (pair) void unregisterActivity(pair[0], pair[1]);
  }
  if (current && !alive.has(keyOf(current.mac, current.session))) current = null;

  for (const act of list) {
    if (act.activityState === "ended" || act.activityState === "dismissed") continue;
    const key = keyOf(act.mac, act.session);
    const comp = all[act.mac];
    if (comp?.ready) {
      const row = comp.rows.find((r) => r.id === act.session);
      if (!isActiveRow(row)) {
        removeStarted(key);
        if (current && current.mac === act.mac && current.session === act.session) current = null;
        await Notify.liveActivityEnd?.(act.session, null, "immediate");
        void unregisterActivity(act.mac, act.session);
        continue;
      }
    }
    addStarted(key);
    startedAtMap.set(key, act.startedAt);
    if (!current) {
      current = {
        mac: act.mac,
        session: act.session,
        title: act.title,
        project: act.project,
        sig: "",
        startedAt: act.startedAt,
        token: act.token,
      };
    }
    if (act.token) void registerActivity(act.mac, act.session, act.token, act.startedAt, true);
  }
}

export async function syncLiveActivityTokens(pk: string) {
  if (Platform.OS !== "ios") return;
  clearActivitySent(pk);
  if (!liveActivitiesEnabled.get()) {
    void unregisterActivity(pk, "*");
    return;
  }
  for (const act of Notify.liveActivityList?.() ?? []) {
    if (act.mac === pk && act.token && act.activityState !== "ended" && act.activityState !== "dismissed") {
      void registerActivity(pk, act.session, act.token, act.startedAt);
    }
  }
  scheduleSync();
}

export function forgetLiveActivity(pk: string) {
  forgetPush(pk);
  for (const k of [...startedAtMap.keys()]) {
    if (k.startsWith(`${pk}\n`)) startedAtMap.delete(k);
  }
  for (const k of [...started]) {
    if (k.startsWith(`${pk}\n`)) removeStarted(k);
  }
  for (const k of [...dismissed]) {
    if (k.startsWith(`${pk}\n`)) removeDismissed(k);
  }
  enqueue(async () => {
    if (current?.mac === pk) {
      const prev = current;
      current = null;
      await Notify.liveActivityEnd?.(prev.session, null, "immediate");
    }
  });
}

export function initLiveActivity(): () => void {
  if (Platform.OS !== "ios" || initialized) return () => {};
  initialized = true;
  const unsubComputers = computers.subscribe(scheduleSync);
  const unsubThread = thread.subscribe(scheduleSync);
  const tokenSub = Notify.addListener("liveActivityToken", (e) => {
    const key = keyOf(e.mac, e.session);
    if (current && current.mac === e.mac && current.session === e.session) {
      current.token = e.token;
    }
    if (liveActivitiesEnabled.get() && started.has(key)) {
      const startedAt = startedAtMap.get(key) ?? current?.startedAt;
      void registerActivity(e.mac, e.session, e.token, startedAt);
    }
  });
  const stateSub = Notify.addListener("liveActivityState", (e) => {
    if (e.state !== "ended" && e.state !== "dismissed") return;
    const key = keyOf(e.mac, e.session);
    if (current && current.mac === e.mac && current.session === e.session) current = null;
    if (e.state === "dismissed") {
      const comp = computers.get()[e.mac];
      const row = comp?.ready ? comp.rows.find((r) => r.id === e.session) : undefined;
      if (comp?.ready && !isActiveRow(row)) removeStarted(key);
      else addDismissed(key);
    } else {
      removeStarted(key);
    }
    void unregisterActivity(e.mac, e.session);
    scheduleSync();
  });
  const appSub = AppState.addEventListener("change", (state) => {
    if (state === "active") enqueue(async () => { await cleanupStale(); await sync(); });
    else if (state === "background") enqueue(endOnBackground);
  });
  enqueue(async () => { await cleanupStale(); await sync(); });
  return () => {
    initialized = false;
    unsubComputers();
    unsubThread();
    tokenSub.remove();
    stateSub.remove();
    appSub.remove();
  };
}
