// Notifications from each Mac (relay-wire rev 4): this phone's APNs token and its notification key N go to the Mac it
// signed in to, which seals each notice to N for this phone alone. Asked for once, at the first sign-in.
import * as Notifications from "expo-notifications";
import Link from "../modules/link";
import Notify from "../modules/notify";
import { pushWords } from "../../app/shared/away";
import { linkOf } from "./link";
import { locked } from "./Lock";
import { computers, thread, threadMacNow } from "./mac/mac";

export type PushTarget = { session: string; title?: string; kind?: string; mac?: string };

const macIdCache = new Map<string, string>();
function rememberMacIds(macs: readonly { pk: string; id?: string }[]) {
  for (const m of macs) if (m.id) macIdCache.set(m.pk, m.id);
}

Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const content = notification.request.content;
    const data = (content.data ?? {}) as Record<string, unknown>;
    const session = typeof data.session === "string" && data.session ? data.session : (content.threadIdentifier || "");
    const targetMac = typeof data.mac === "string" ? data.mac : "";
    const curMac = threadMacNow();
    const sameMac = !targetMac || targetMac === curMac || macIdCache.get(curMac) === targetMac;
    const open = !locked.get() && session !== "" && thread.get()?.id === session && sameMac;
    return {
      shouldShowBanner: !open,
      shouldShowList: !open,
      shouldPlaySound: !open,
      shouldSetBadge: false,
    };
  },
});

// Deduplicate token registration per Mac this run so reconnects/upgrades don't spam Keychain + Mac disk writes.
const sent = new Map<string, string>();
const sentActivity = new Map<string, { sig: string; push: boolean }>();
const inFlightActivity = new Set<string>();
const handledNotifications = new Set<string>();
let lastToken: string | null = null;
let lastKey: { device: string; n: string } | null = null;

// Re-register all connected Macs if APNs rotates the device token mid-run.
Notifications.addPushTokenListener((ev) => {
  const next = typeof ev.data === "string" ? ev.data : "";
  if (!next || next === lastToken) return;
  lastToken = next;
  sent.clear();
  for (const [pk, comp] of Object.entries(computers.get())) {
    if (comp.ready) void register(pk);
  }
});

const sessionListeners = new Set<(target: PushTarget) => void>();
let pendingSession: PushTarget | null = null;

/** The native APNs token, not Expo's service. A failure only leaves this Mac without notifications. */
export async function register(pk: string) {
  try {
    const asked = await Notifications.getPermissionsAsync();
    const granted = asked.granted || (asked.canAskAgain && (await Notifications.requestPermissionsAsync()).granted);
    const macs = await Link.macs();
    rememberMacIds(macs);
    const device = macs.find((m) => m.pk === pk)?.device;
    if (!granted || !device) return;
    const token = lastToken ?? String((await Notifications.getDevicePushTokenAsync()).data);
    lastToken = token;
    const n = lastKey?.device === device ? lastKey.n : await Notify.key(device, pushWords(false));
    lastKey = { device, n };
    const sig = `${device}|${token}|${n}`;
    if (sent.get(pk) === sig) return;
    const reply = await linkOf(pk).ask({ op: "push", n, token });
    if (reply.ok) sent.set(pk, sig);
  } catch (e) {
    console.warn("notifications:", e);
  }
}

/** Clears this phone's push registration on computer `pk` before forgetting it. */
export async function unregisterPush(pk: string) {
  sent.delete(pk);
  try {
    if (linkOf(pk).streamNow() >= 0) await linkOf(pk).ask({ op: "push", n: "", token: "" }, 3_000);
  } catch {}
}

/** Dismisses delivered iOS notifications in Notification Center belonging to `session`. */
export async function dismissSessionNotifications(session: string) {
  if (!session) return;
  try {
    const presented = await Notifications.getPresentedNotificationsAsync();
    for (const item of presented) {
      const content = item.request.content;
      const data = (content.data ?? {}) as Record<string, unknown>;
      const sid = typeof data.session === "string" && data.session ? data.session : (content.threadIdentifier || "");
      if (sid === session) void Notifications.dismissNotificationAsync(item.request.identifier).catch(() => {});
    }
  } catch {}
}

export async function registerActivity(pk: string, session: string, token: string, startedAt?: number, force = false): Promise<boolean> {
  if (!pk || !session || !token) return false;
  const key = `${pk}\n${session}`;
  inFlightActivity.add(key);
  try {
    const started = startedAt !== undefined && Number.isFinite(startedAt) ? Math.floor(startedAt) : undefined;
    const sig = `${token}|${started ?? ""}`;
    const prev = sentActivity.get(key);
    if (!force && prev?.sig === sig) return prev.push;
    if (prev?.sig !== sig) sentActivity.delete(key);
    const reply = await linkOf(pk).ask({ op: "activity", session, token, ...(started !== undefined ? { started_at: started } : {}) });
    if (!reply.ok) {
      sentActivity.delete(key);
      return false;
    }
    const push = reply.push === true;
    sentActivity.set(key, { sig, push });
    return push;
  } catch {
    sentActivity.delete(key);
    return false;
  } finally {
    inFlightActivity.delete(key);
  }
}

/** Whether the Mac confirmed it can push Live Activity updates for this session right now. */
export function activityCanPush(pk: string, session: string): boolean {
  return sentActivity.get(`${pk}\n${session}`)?.push === true;
}

/** Whether a Live Activity push registration RPC is currently in flight for this session. */
export function isActivityRegistering(pk: string, session: string): boolean {
  return inFlightActivity.has(`${pk}\n${session}`);
}

export async function unregisterActivity(pk: string, session: string) {
  if (!pk || !session) return;
  if (session === "*") clearActivitySent(pk);
  else sentActivity.delete(`${pk}\n${session}`);
  try {
    await linkOf(pk).ask({ op: "activity", session, token: "" });
  } catch {}
}

export function clearActivitySent(pk: string) {
  for (const k of [...sentActivity.keys()]) {
    if (k.startsWith(`${pk}\n`)) sentActivity.delete(k);
  }
}

export const forgetPush = (pk: string) => {
  sent.delete(pk);
  clearActivitySent(pk);
};

export function parseSessionUrl(url: string): PushTarget | null {
  if (!url.startsWith("brigadier://")) return null;
  const body = url.slice("brigadier://".length).split(/[?#]/)[0] ?? "";
  const parts = body.split("/");
  if (parts[0] !== "session") return null;
  if (parts.length === 2 && parts[1]) {
    try {
      return { session: decodeURIComponent(parts[1]) };
    } catch {
      return null;
    }
  }
  if (parts.length >= 3 && parts[2]) {
    try {
      const mac = parts[1] ? decodeURIComponent(parts[1]) : undefined;
      const session = decodeURIComponent(parts[2]);
      return session ? { mac, session } : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function openSessionLink(url: string): boolean {
  const target = parseSessionUrl(url);
  if (!target) return false;
  if (sessionListeners.size > 0) {
    pendingSession = null;
    sessionListeners.forEach((handler) => handler(target));
  } else {
    pendingSession = target;
  }
  return true;
}

function targetOf(response: Notifications.NotificationResponse | null | undefined): PushTarget | null {
  const content = response?.notification.request.content;
  if (!content) return null;
  const data = (content.data ?? {}) as Record<string, unknown>;
  const session = typeof data.session === "string" && data.session ? data.session : (content.threadIdentifier || "");
  if (!session) return null;
  const title = typeof data.title === "string" && data.title ? data.title : (content.title || undefined);
  const kind = typeof data.kind === "string" && data.kind ? data.kind : undefined;
  const mac = typeof data.mac === "string" && data.mac ? data.mac : undefined;
  return { session, title, kind, mac };
}

/** Subscribes to push notification and Live Activity deep-link taps (cold launch + background resume). */
export function onSessionOpen(handler: (target: PushTarget) => void): () => void {
  sessionListeners.add(handler);
  if (pendingSession) {
    const held = pendingSession;
    pendingSession = null;
    handler(held);
  }
  const dispatch = (response: Notifications.NotificationResponse | null | undefined) => {
    const id = response?.notification.request.identifier;
    if (!id || handledNotifications.has(id)) return;
    const target = targetOf(response);
    if (!target) return;
    handledNotifications.add(id);
    handler(target);
  };
  void Notifications.getLastNotificationResponseAsync().then(dispatch).catch(() => {});
  const sub = Notifications.addNotificationResponseReceivedListener(dispatch);
  return () => {
    sessionListeners.delete(handler);
    sub.remove();
  };
}
