// Notifications from each Mac (relay-wire rev 4): this phone's APNs token and its notification key N go to the Mac it
// signed in to, which seals each notice to N for this phone alone. Asked for once, at the first sign-in.
import * as Notifications from "expo-notifications";
import { AppState } from "react-native";
import Link from "../modules/link";
import Notify from "../modules/notify";
import { pushWords } from "../../app/shared/away";
import { store } from "../../app/shared/store";
import { linkOf } from "./link";
import { locked } from "./Lock";
import { computers, thread, threadMacNow } from "./mac/mac";
import { refusal } from "./powers/powers";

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
// Each Mac's Live Activity token as it last took it, and whether it can push to it.
const sentActivity = new Map<string, { token: string; push: boolean }>();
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

/** What iOS allows here ("hidden": allowed, but shown nowhere; null until read), and why a computer couldn't be told where to send. */
type Allowed = "on" | "blocked" | "hidden" | "unasked" | null;
export const notices = store<{ allowed: Allowed; failed: Record<string, string> }>({ allowed: null, failed: {} });

const setFailed = (pk: string, error?: string) => {
  const { [pk]: was, ...failed } = notices.get().failed;
  if (was !== error) notices.set({ ...notices.get(), failed: error ? { ...failed, [pk]: error } : failed });
};

function allowedOf(asked: Notifications.NotificationPermissionsStatus): Allowed {
  const { ios } = asked;
  const hidden = ios && [ios.allowsAlert, ios.allowsDisplayOnLockScreen, ios.allowsDisplayInNotificationCenter].every((each) => each === false);
  const allowed = asked.granted ? (hidden ? "hidden" : "on") : asked.canAskAgain ? "unasked" : "blocked";
  if (allowed !== notices.get().allowed) notices.set({ ...notices.get(), allowed });
  return allowed;
}

/** Reads what iOS allows again, and tells each connected computer that doesn't know this phone yet. */
export async function checkNotices() {
  const was = notices.get().allowed;
  const allowed = allowedOf(await Notifications.getPermissionsAsync());
  if (was !== null && was !== allowed && allowed === "on") retryNotices();
}
// Turned on or off in iOS's Settings, then back here.
AppState.addEventListener("change", (state) => state === "active" && void checkNotices().catch(() => {}));

/** What iOS allows, asked for where it may be. */
async function askIos(): Promise<Allowed> {
  const asked = await Notifications.getPermissionsAsync();
  return allowedOf(!asked.granted && asked.canAskAgain ? await Notifications.requestPermissionsAsync() : asked);
}

/** Allow, with no computer connected too: each one is told as it connects. */
export const allowNotices = () => void askIos().then(retryNotices).catch((e) => console.warn("notifications:", e));

/** Registers with each connected computer that hasn't taken this phone's token, asking iOS first where it may. */
export function retryNotices() {
  for (const [pk, comp] of Object.entries(computers.get())) if (comp.ready || notices.get().failed[pk]) void register(pk);
}

/** The native APNs token, not Expo's service. A failure leaves this Mac without notifications, and Settings says so. */
export async function register(pk: string) {
  try {
    const allowed = await askIos();
    const macs = await Link.macs();
    rememberMacIds(macs);
    const device = macs.find((m) => m.pk === pk)?.device;
    if ((allowed !== "on" && allowed !== "hidden") || !device) return setFailed(pk);
    const token = lastToken ?? String((await Notifications.getDevicePushTokenAsync()).data);
    lastToken = token;
    const n = lastKey?.device === device ? lastKey.n : await Notify.key(device, pushWords(false));
    lastKey = { device, n };
    const sig = `${device}|${token}|${n}`;
    if (sent.get(pk) === sig) return setFailed(pk);
    const reply = await linkOf(pk).ask({ op: "push", n, token });
    if (reply.ok) sent.set(pk, sig);
    setFailed(pk, reply.ok ? undefined : refusal(reply));
  } catch (e) {
    console.warn("notifications:", e);
    setFailed(pk, e instanceof Error ? e.message : String(e));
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

/** Gives Mac `pk` its card's push token, so it keeps the card current while the phone is locked; whether it can push. */
export async function registerActivity(pk: string, token: string, force = false): Promise<boolean> {
  if (!pk || !token) return false;
  const prev = sentActivity.get(pk);
  if (!force && prev?.token === token) return prev.push;
  sentActivity.delete(pk);
  try {
    const reply = await linkOf(pk).ask({ op: "activity", token });
    if (!reply.ok) return false;
    const push = reply.push === true;
    sentActivity.set(pk, { token, push });
    return push;
  } catch {
    return false;
  }
}

export async function unregisterActivity(pk: string) {
  if (!pk) return;
  sentActivity.delete(pk);
  try {
    await linkOf(pk).ask({ op: "activity", token: "" });
  } catch {}
}

export const clearActivitySent = (pk: string) => sentActivity.delete(pk);

export const forgetPush = (pk: string) => {
  sent.delete(pk);
  setFailed(pk);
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
