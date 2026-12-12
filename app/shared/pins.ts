// Pinned places in the sidebar: app pages, web pages and single notes, kept by Rust across every project.

export type AppPagePinId = "home" | "pulls" | "extensions" | "usage";

export type PagePin = { id: string; kind: "page"; page: AppPagePinId };
export type WebPin = { id: string; kind: "web"; url: string; label: string; icon?: string | null };
export type NotePin = { id: string; kind: "note"; project: string; note: string; label: string; emoji?: string | null };
export type Pin = PagePin | WebPin | NotePin;

/** App pages that can be pinned to the sidebar, in menu order, with their routes and short tile labels. */
export const APP_PAGES: readonly { page: AppPagePinId; label: string; shortLabel: string; hash: string }[] = [
  { page: "home", label: "Home", shortLabel: "Home", hash: "" },
  { page: "pulls", label: "Pull requests", shortLabel: "Pulls", hash: "#pull-requests" },
  { page: "extensions", label: "Extensions", shortLabel: "Extensions", hash: "#settings/plugins" },
  { page: "usage", label: "Usage", shortLabel: "Usage", hash: "#settings/usage" },
];

/** Stable id for an app page's pin. */
export const pagePinId = (page: AppPagePinId): string => `page:${page}`;

/** Default pins before the user changes them: Home and Pull requests. */
export const DEFAULT_PINS: readonly Pin[] = [
  { id: pagePinId("home"), kind: "page", page: "home" },
  { id: pagePinId("pulls"), kind: "page", page: "pulls" },
];

/** An id made here for a web or note pin so the UI shows it at once and reconciles with Rust by id. */
export const newPinId = (): string => `pin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

export function appPageInfo(page: AppPagePinId) {
  return APP_PAGES.find((each) => each.page === page)!;
}

/** Whether two pins point to the same place. */
export function samePlace(a: Pin, b: Pin): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "page" && b.kind === "page") return a.page === b.page;
  if (a.kind === "web" && b.kind === "web") return a.url === b.url;
  if (a.kind === "note" && b.kind === "note") return a.project === b.project && a.note === b.note;
  return false;
}

export const findPagePin = (pins: readonly Pin[], page: AppPagePinId): PagePin | undefined =>
  pins.find((pin): pin is PagePin => pin.kind === "page" && pin.page === page);

export const findWebPin = (pins: readonly Pin[], url: string): WebPin | undefined =>
  pins.find((pin): pin is WebPin => pin.kind === "web" && pin.url === url);

export const findNotePin = (pins: readonly Pin[], project: string, note: string): NotePin | undefined =>
  pins.find((pin): pin is NotePin => pin.kind === "note" && pin.project === project && pin.note === note);

export const PIN_WORDS = {
  pin: "Pin",
  unpin: "Unpin",
  pinToSidebar: "Pin to sidebar",
  unpinFromSidebar: "Unpin from sidebar",
  addTooltip: "Pin a place to the sidebar",
  openNow: "Open now",
  pages: "Pages",
  nothingToPin: "Open a web page or note to pin it",
  listLabel: "Pinned places",
  failed: (error: string) => `Couldn't update pins: ${error}`,
} as const;
