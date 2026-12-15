// Pinned places in the sidebar, kept by Rust across every project: app pages, web pages, single notes, sessions, a
// session's tabs, projects, folders, Settings and Extensions pages, devices and pull requests.

export type AppPagePinId = "pulls" | "notes" | "scheduled" | "extensions" | "usage";

export type PagePin = { id: string; kind: "page"; page: AppPagePinId };
export type WebPin = { id: string; kind: "web"; url: string; label: string; icon?: string | null };
export type NotePin = { id: string; kind: "note"; project: string; note: string; label: string; emoji?: string | null };
export type SessionPin = { id: string; kind: "session"; session: string; label: string };
/** A session's tab (`owner`), or Home's in `project` (`owner` empty): `tab` fronts that very tab while it's open, else its kind opens on `target`. */
export type TabPin = { id: string; kind: "tab"; owner: string; project: string; tab: string; tabKind: string; target?: string; label: string };
export type ProjectPin = { id: string; kind: "project"; project: string; label: string };
export type FolderPin = { id: string; kind: "folder"; folder: string; label: string };
/** A Settings route; `plugins/<detail>` is an extension's page in the Extensions sheet. */
export type SettingsPin = { id: string; kind: "settings"; route: string; label: string };
export type DevicePin = { id: string; kind: "device"; device: string; label: string };
export type PrPin = { id: string; kind: "pr"; ref: string; label: string };
export type Pin = PagePin | WebPin | NotePin | SessionPin | TabPin | ProjectPin | FolderPin | SettingsPin | DevicePin | PrPin;
/** A place not pinned yet: a pin with no id. */
export type Place = Pin extends infer Each ? (Each extends Pin ? Omit<Each, "id"> : never) : never;

/** App pages that can be pinned to the sidebar, in menu order, with their routes and short tile labels. */
export const APP_PAGES: readonly { page: AppPagePinId; label: string; hash: string }[] = [
  { page: "pulls", label: "Pull requests", hash: "#pull-requests" },
  { page: "scheduled", label: "Scheduled", hash: "#scheduled" },
  { page: "notes", label: "Notes", hash: "#notes" },
  { page: "extensions", label: "Extensions", hash: "#settings/plugins" },
  { page: "usage", label: "Usage", hash: "#settings/usage" },
];

/** Stable id for an app page's pin. */
export const pagePinId = (page: AppPagePinId): string => `page:${page}`;

/** Default pins before the user changes them: Pull requests and Scheduled. */
export const DEFAULT_PINS: readonly Pin[] = [
  { id: pagePinId("pulls"), kind: "page", page: "pulls" },
  { id: pagePinId("scheduled"), kind: "page", page: "scheduled" },
];

/** An id made here for a web or note pin so the UI shows it at once and reconciles with Rust by id. */
export const newPinId = (): string => `pin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

export function appPageInfo(page: AppPagePinId) {
  return APP_PAGES.find((each) => each.page === page)!;
}

/** What a pin points to beside its kind, as Rust's `place`: two of one kind with the same are one place. */
export function placeOf(pin: Place): string {
  if (pin.kind === "page") return pin.page;
  if (pin.kind === "web") return pin.url;
  if (pin.kind === "note") return `${pin.project}/${pin.note}`;
  if (pin.kind === "session") return pin.session;
  if (pin.kind === "tab") return `${pin.owner}/${pin.project}/${pin.tabKind}/${pin.target ?? pin.tab}`;
  if (pin.kind === "project") return pin.project;
  if (pin.kind === "folder") return pin.folder;
  if (pin.kind === "settings") return pin.route;
  if (pin.kind === "device") return pin.device;
  return pin.ref.toLowerCase();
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
  addTooltip: "Add a place to favorites",
  openNow: "Open now",
  pages: "Pages",
  nothingToPin: "Open something to add it",
  pinCommand: (label: string) => `Add “${label}” to favorites`,
  listLabel: "Favorites",
  failed: (error: string) => `Couldn't update favorites: ${error}`,
} as const;
