// Pinned places in the sidebar, kept by Rust across every project: app pages, web pages, single notes, sessions, a
// session's tabs, live folders, Settings and Extensions pages and devices.

import { store } from "./store";

export type AppPagePinId = "notes" | "scheduled" | "extensions";

export type PagePin = { id: string; kind: "page"; page: AppPagePinId };
export type WebPin = { id: string; kind: "web"; url: string; label: string; icon?: string | null };
export type NotePin = { id: string; kind: "note"; project: string; note: string; label: string; emoji?: string | null };
export type SessionPin = { id: string; kind: "session"; session: string; label: string };
/** A session's tab (`owner`), or Home's in `project` (`owner` empty): `tab` fronts that very tab while it's open, else its kind opens on `target`. */
export type TabPin = { id: string; kind: "tab"; owner: string; project: string; tab: string; tabKind: string; target?: string; label: string };
/** A live folder; a plain one is never a favorite. */
export type FolderPin = { id: string; kind: "folder"; folder: string; label: string };
/** A Settings route; `plugins/<detail>` is an extension's page in the Extensions sheet. */
export type SettingsPin = { id: string; kind: "settings"; route: string; label: string };
export type DevicePin = { id: string; kind: "device"; device: string; label: string };
export type Pin = PagePin | WebPin | NotePin | SessionPin | TabPin | FolderPin | SettingsPin | DevicePin;
/** A place not pinned yet: a pin with no id. */
export type Place = Pin extends infer Each ? (Each extends Pin ? Omit<Each, "id"> : never) : never;

/** App pages that can be pinned to the sidebar, in menu order, with their routes and short tile labels. */
export const APP_PAGES: readonly { page: AppPagePinId; label: string; hash: string }[] = [
  { page: "scheduled", label: "Scheduled", hash: "#scheduled" },
  { page: "notes", label: "Notes", hash: "#notes" },
  { page: "extensions", label: "Extensions", hash: "#settings/plugins" },
];

/** Stable id for an app page's pin. */
export const pagePinId = (page: AppPagePinId): string => `page:${page}`;

/** Default pins before the user changes them: one row of three. */
export const DEFAULT_PINS: readonly Pin[] = (["notes", "scheduled", "extensions"] as const).map((page) => ({ id: pagePinId(page), kind: "page", page }));

/** An id made here for a web or note pin so the UI shows it at once and reconciles with Rust by id. */
export const newPinId = (): string => `pin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

export function appPageInfo(page: AppPagePinId) {
  return APP_PAGES.find((each) => each.page === page)!;
}

const KINDS: readonly Pin["kind"][] = ["page", "web", "note", "session", "tab", "folder", "settings", "device"];

/** Whether this version shows `pin`: an older Rust still answering after an update, or a list kept from it, may hold a page or a kind since removed. */
const isShown = (pin: Pin): boolean => (pin.kind === "page" ? APP_PAGES.some((each) => each.page === pin.page) : KINDS.includes(pin.kind));

/** What a pin points to beside its kind, as Rust's `place`: two of one kind with the same are one place. */
export function placeOf(pin: Place): string {
  if (pin.kind === "page") return pin.page;
  if (pin.kind === "web") return pin.url;
  if (pin.kind === "note") return `${pin.project}/${pin.note}`;
  if (pin.kind === "session") return pin.session;
  if (pin.kind === "tab") return `${pin.owner}/${pin.project}/${pin.tabKind}/${pin.target ?? pin.tab}`;
  if (pin.kind === "folder") return pin.folder;
  if (pin.kind === "settings") return pin.route;
  return pin.device;
}

/** Whether two pins point to the same place. */
export const samePlace = (a: Place, b: Place): boolean => a.kind === b.kind && placeOf(a) === placeOf(b);

export const findPin = (pins: readonly Pin[], place: Place): Pin | undefined => pins.find((pin) => samePlace(pin, place));

export const findPagePin = (pins: readonly Pin[], page: AppPagePinId): PagePin | undefined =>
  pins.find((pin): pin is PagePin => pin.kind === "page" && pin.page === page);

export const findWebPin = (pins: readonly Pin[], url: string): WebPin | undefined =>
  pins.find((pin): pin is WebPin => pin.kind === "web" && pin.url === url);

export const findNotePin = (pins: readonly Pin[], project: string, note: string): NotePin | undefined =>
  pins.find((pin): pin is NotePin => pin.kind === "note" && pin.project === project && pin.note === note);

/** The top tiles' words: favorites, never "pin", which is a space's pinned chats, projects and folders. */
export const PIN_WORDS = {
  unpin: "Remove from favorites",
  addToFavorites: "Add to favorites",
  removeFromFavorites: "Remove from favorites",
  pinCommand: (label: string) => `Add “${label}” to favorites`,
  listLabel: "Favorites",
  failed: (error: string) => `Couldn't update favorites: ${error}`,
} as const;

type Reply = { ok?: boolean; rev?: number; pins?: Pin[]; error?: unknown };
type Action = { args: string[]; change: (now: Pin[]) => Pin[]; out?: boolean };

/**
 * One computer's pins as Rust keeps them (crates/cli/src/pins.rs): each change shows at once and goes out in turn, one at
 * a time; answered, the shown list reconciles by `rev`; refused, only it goes. `run` runs `pins` with `args`; one it
 * answers `disconnected` waits for the next `pump`. `landed`: a change Rust took, at its `rev`.
 */
export function pinBook(first: readonly Pin[], run: (args: string[], answer: (reply: Reply) => void) => void, { landed, failed }: { landed?: (rev: number | null) => void; failed: (reply: Reply) => void }) {
  let rev: number | null = null;
  let rust: Pin[] = first.filter(isShown);
  const pending: Action[] = [];
  const shown = store(rust);
  const draw = () => shown.set(pending.reduce((now, action) => action.change(now), rust));
  const land = (reply: Reply) => {
    if (rev === null || (typeof reply.rev === "number" && reply.rev >= rev)) {
      rev = typeof reply.rev === "number" ? reply.rev : (rev ?? 0);
      if (Array.isArray(reply.pins)) rust = reply.pins.filter(isShown);
    }
    draw();
  };
  /** Reads Rust's pins again: one it changed on its own. */
  const read = () => run(["pins"], (reply) => reply.ok && land(reply));
  const pump = () => {
    const action = pending[0];
    if (!action || action.out) return;
    action.out = true;
    run(["pins", ...action.args], (reply) => {
      if (pending[0] !== action) return;
      if (reply.error === "disconnected") return void (action.out = false);
      pending.shift();
      if (reply.ok) (land(reply), landed?.(rev));
      else (draw(), failed(reply), read());
      pump();
    });
  };
  const act = (action: Action) => {
    pending.push(action);
    draw();
    pump();
  };
  return {
    get: shown.get,
    subscribe: shown.subscribe,
    read,
    pump,
    act,
    idle: () => pending.length === 0,
    unpin: (id: string) => act({ args: ["remove", id], change: (now) => now.filter((each) => each.id !== id) }),
    order: (ids: string[]) => {
      const rank = (id: string) => {
        const at = ids.indexOf(id);
        return at < 0 ? ids.length : at;
      };
      act({ args: ["order", ...ids], change: (now) => [...now].sort((a, b) => rank(a.id) - rank(b.id)) });
    },
  };
}
