// What the phone shows over a session's thread, told to its computer (`focus_set`, crates/core/src/message/context.rs)
// a moment after it changes and again before each message from here, so its agent hears the phone's view, never the
// Mac's last one.
import { useEffect, useSyncExternalStore } from "react";
import { store } from "../../../app/shared/store";
import { linkOf } from "../link";
import { type Open, sheet } from "../sheets/open";
import { computers, thread } from "./mac";

const WAIT_MS = 250;
/** The device the device sheet shows now, by session: it may pick one after it opens. */
const devices = store<Record<string, string>>({});
/** What each session's computer should hear, and what it took last. */
const wanted = new Map<string, { pk: string; focus: string }>();
const told = new Map<string, string>();

/** The device sheet over session `id` shows `device` now; "" once it shows none. */
export const deviceShown = (id: string, device: string) => void (devices.get()[id] !== device && devices.set({ ...devices.get(), [id]: device }));

function snapshot(id: string): string {
  const open: Open | null = sheet.get()?.id === id ? sheet.get() : null;
  const now = thread.get();
  const tabs = (now?.id === id && now.session?.tabs?.open) || [];
  const kinds: Record<string, number> = {};
  for (const t of tabs) kinds[t.kind] = (kinds[t.kind] ?? 0) + 1;
  const base = { screen: "phone", tab: { id: "chat", kind: "chat" }, tabs: { count: tabs.length, kinds } };
  const device = devices.get()[id] || (open?.kind === "device" ? open.device : undefined);
  const url = open?.kind === "screen" ? (tabs.find((t) => t.id === open.tab)?.target ?? "") : "";
  const more =
    open?.kind === "screen" ? { tab: { id: open.tab, kind: "browser", title: "", target: url }, browser: { tabId: open.tab, title: "", url } }
    : open?.kind === "file" ? { tab: { id: open.path, kind: "file", title: "", target: open.path }, file: { path: open.path } }
    : open?.kind === "changes" ? { review: { scope: open.scope ?? "last", file: open.file?.path } }
    : open?.kind === "terminal" ? { terminal: { open: true, id: open.tab } }
    : open?.kind === "device" && device ? { device }
    : {};
  return JSON.stringify({ ...base, ...more });
}

function tell(id: string, again = false) {
  const want = wanted.get(id);
  // Only to a computer signed in now: before that a request would go ahead of the handshake, or throw with none.
  if (!want || !computers.get()[want.pk]?.ready || (!again && told.get(id) === `${want.pk}\n${want.focus}`)) return;
  const sent = `${want.pk}\n${want.focus}`;
  try {
    linkOf(want.pk).request({ op: "focus_set", session: id, focus: JSON.parse(want.focus) }, (reply) => void (reply.ok && told.set(id, sent)));
  } catch {} // The stream ended just now: the next change or message tells it again.
}

/** Tells session `id`'s computer the phone's view again before a message from here: the Mac may have told its own since. */
export const tellFocus = (id: string) => tell(id, true);

const subscribe = (f: () => void) => {
  const offs = [sheet, devices, thread].map((s) => s.subscribe(f));
  return () => offs.forEach((off) => off());
};

/** Publishes what the phone shows over session `id`'s thread, on computer `pk`, while it's open. */
export function usePhoneFocus(id: string, pk: string): void {
  const focus = useSyncExternalStore(subscribe, () => snapshot(id));
  useEffect(() => {
    wanted.set(id, { pk, focus });
    const timer = setTimeout(() => tell(id), WAIT_MS);
    return () => clearTimeout(timer);
  }, [id, pk, focus]);
}
