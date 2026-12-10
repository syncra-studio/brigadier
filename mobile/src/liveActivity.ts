import { AppState, Platform } from "react-native";
import { closed } from "../../app/shared/session/actions";
import type { Row } from "../../app/shared/rows";
import { store } from "../../app/shared/store";
import Notify, { type LiveActivityPhase } from "../modules/notify";
import { computers, shown, thread } from "./mac/mac";
import { clearActivitySent, forgetPush, registerActivity, unregisterActivity } from "./push";

const ENABLED_KEY = "live-activities";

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

function pickActive(): { winner: Active | null; pendingCount: number } {
  const all = computers.get();
  const openId = thread.get()?.id;
  const active: Active[] = [];
  for (const [mac, list] of Object.entries(all)) {
    if (!list.ready) continue;
    for (const row of list.rows) {
      if (!shown(row) || (row.mark !== "working" && row.mark !== "needs")) {
        startedAtMap.delete(keyOf(mac, row.id));
        continue;
      }
      const open = openId === row.id;
      const priority = row.mark === "needs" ? (open ? 0 : 1) : open ? 2 : 3;
      const project = list.projects.find((p) => p.id === row.project)?.name ?? "";
      active.push({ mac, row, project, priority });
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
  startedAtMap.delete(keyOf(prev.mac, prev.session));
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
    const res = await Notify.liveActivityStart?.(
      { mac, session: row.id, project, title },
      { state, detail, startedAt, pendingCount },
    );
    if (!res) return;
    current = { mac, session: row.id, title, project, sig, startedAt, token: res.token };
    if (res.token) void registerActivity(mac, row.id, res.token, startedAt);
    return;
  }

  if (current.sig === sig) return;
  const attrsChanged = current.title !== title || current.project !== project;
  if (attrsChanged) {
    const res = await Notify.liveActivityStart?.(
      { mac, session: row.id, project, title },
      { state, detail, startedAt, pendingCount },
    );
    if (res) {
      current = { mac, session: row.id, title, project, sig, startedAt, token: res.token || current.token };
      if (current.token) void registerActivity(mac, row.id, current.token, startedAt);
    }
    return;
  }

  const ok = await Notify.liveActivityUpdate?.(row.id, { state, detail, startedAt, pendingCount });
  if (ok) {
    current.sig = sig;
  } else {
    current = null;
    await sync();
  }
}

async function cleanupStale() {
  if (Platform.OS !== "ios") return;
  const list = Notify.liveActivityList?.() ?? [];
  if (!list.length) return;
  if (!liveActivitiesEnabled.get()) {
    await Notify.liveActivityEnd?.("*", null, "immediate");
    return;
  }
  const all = computers.get();
  for (const act of list) {
    if (act.activityState === "ended" || act.activityState === "dismissed") continue;
    const comp = all[act.mac];
    if (comp?.ready) {
      const row = comp.rows.find((r) => r.id === act.session);
      if (!row || !shown(row) || (row.mark !== "working" && row.mark !== "needs")) {
        await Notify.liveActivityEnd?.(act.session, null, "immediate");
        void unregisterActivity(act.mac, act.session);
        continue;
      }
    }
    startedAtMap.set(keyOf(act.mac, act.session), act.startedAt);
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
    if (act.token) void registerActivity(act.mac, act.session, act.token, act.startedAt);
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
    if (current && current.mac === e.mac && current.session === e.session) {
      current.token = e.token;
    }
    if (liveActivitiesEnabled.get()) {
      const started = startedAtMap.get(keyOf(e.mac, e.session)) ?? current?.startedAt;
      void registerActivity(e.mac, e.session, e.token, started);
    }
  });
  const stateSub = Notify.addListener("liveActivityState", (e) => {
    if (e.state === "ended" || e.state === "dismissed") {
      if (current && current.mac === e.mac && current.session === e.session) current = null;
      void unregisterActivity(e.mac, e.session);
    }
  });
  const appSub = AppState.addEventListener("change", (state) => {
    if (state === "active") enqueue(async () => { await cleanupStale(); await sync(); });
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
