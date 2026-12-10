// Notifications from each Mac (relay-wire rev 4): this phone's APNs token and its notification key N go to the Mac it
// signed in to, which seals each notice to N for this phone alone. Asked for once, at the first sign-in.
import * as Notifications from "expo-notifications";
import Link from "../modules/link";
import Notify from "../modules/notify";
import { pushWords } from "../../app/shared/away";
import { linkOf } from "./link";

export type PushTarget = { session: string; title?: string; kind?: string };

// Deduplicate token registration per Mac this run so reconnects/upgrades don't spam Keychain + Mac disk writes.
const sent = new Map<string, string>();
let lastToken: string | null = null;
let lastKey: { device: string; n: string } | null = null;

/** The native APNs token, not Expo's service. A failure only leaves this Mac without notifications. */
export async function register(pk: string) {
  try {
    const asked = await Notifications.getPermissionsAsync();
    const granted = asked.granted || (asked.canAskAgain && (await Notifications.requestPermissionsAsync()).granted);
    const device = (await Link.macs()).find((m) => m.pk === pk)?.device;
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

export const forgetPush = (pk: string) => void sent.delete(pk);

function targetOf(response: Notifications.NotificationResponse | null | undefined): PushTarget | null {
  const content = response?.notification.request.content;
  if (!content) return null;
  const data = (content.data ?? {}) as Record<string, unknown>;
  const session = typeof data.session === "string" && data.session ? data.session : (content.threadIdentifier || "");
  if (!session) return null;
  const title = typeof data.title === "string" && data.title ? data.title : (content.title || undefined);
  const kind = typeof data.kind === "string" && data.kind ? data.kind : undefined;
  return { session, title, kind };
}

/** Subscribes to push notification taps (both cold launch and background resume), deduplicated by notification id. */
export function onNotificationOpen(handler: (target: PushTarget) => void): () => void {
  const handled = new Set<string>();
  const dispatch = (response: Notifications.NotificationResponse | null | undefined) => {
    const id = response?.notification.request.identifier;
    if (!id || handled.has(id)) return;
    const target = targetOf(response);
    if (!target) return;
    handled.add(id);
    handler(target);
  };
  void Notifications.getLastNotificationResponseAsync().then(dispatch).catch(() => {});
  const sub = Notifications.addNotificationResponseReceivedListener(dispatch);
  return () => sub.remove();
}
