import { useEffect, useSyncExternalStore } from "react";

import { DEFAULT_PINS, PIN_WORDS, type AppPagePinId, type Pin, type Place, findNotePin, findPagePin, findPin, findWebPin, newPinId, pagePinId, pinBook, samePlace } from "../../../shared/pins";
import { UNTITLED_NOTE } from "../../../shared/notes";
import { shownAddress } from "../browser/address";
import { showToast } from "../components/toast";
import { ask, useDaemonStatus } from "../daemon";

/*
 * The sidebar's pins, as app/shared/pins.ts keeps them with Rust (crates/cli/src/pins.rs). The tiles are
 * sidebar/pins.tsx's.
 */

// A change landed in one window: the others read Rust's again, as localStorage's write reaches them.
const CHANGED = "pins.changed";
// The pins last shown, so a start draws them before Rust answers.
const LAST = "pins.last";

const book = pinBook((JSON.parse(localStorage.getItem(LAST) ?? "null") as Pin[] | null) ?? DEFAULT_PINS, (args, answer) => ask({ op: "run", args }, answer), {
  landed: (rev) => localStorage.setItem(CHANGED, String(rev)),
  failed: (reply) => showToast(PIN_WORDS.failed(String(reply.error ?? "it failed")), { tone: "error" }),
});

book.subscribe(() => localStorage.setItem(LAST, JSON.stringify(book.get())));

/** Reads Rust's pins again: one it changed on its own. */
export const readPins = book.read;

export const usePins = (): Pin[] => useSyncExternalStore(book.subscribe, book.get);
export { findNotePin, findPagePin, findWebPin };

/** Reads the pins once Rust is there and again on focus: the sidebar's, and Settings' for its pin entries. */
export function usePinsFromRust(): void {
  const { daemon } = useDaemonStatus();
  useEffect(() => {
    if (!daemon) return;
    readPins();
    book.pump();
    const onFocus = () => book.idle() && readPins();
    const onChanged = (event: StorageEvent) => event.key === CHANGED && onFocus();
    window.addEventListener("focus", onFocus);
    window.addEventListener("storage", onChanged);
    return () => (window.removeEventListener("focus", onFocus), window.removeEventListener("storage", onChanged));
  }, [daemon]);
}

function addPin(pin: Pin): void {
  book.act({
    args: ["add", JSON.stringify(pin)],
    change: (now) => {
      const at = now.findIndex((each) => each.id === pin.id || samePlace(each, pin));
      return at >= 0 ? now.with(at, { ...now[at]!, ...pin, id: now[at]!.id } as Pin) : [...now, pin];
    },
  });
}

export const pinPage = (page: AppPagePinId) => addPin({ id: pagePinId(page), kind: "page", page });

export const pinPlace = (place: Place, id = place.kind === "page" ? pagePinId(place.page) : newPinId()) => addPin({ ...place, id } as Pin);

export function togglePin(place: Place): void {
  const existing = findPin(book.get(), place);
  if (existing) unpin(existing.id);
  else pinPlace(place);
}


export function pinWeb(url: string, label?: string, icon?: string | null): void {
  if (!/^https?:\/\//i.test(url)) return;
  addPin({ id: newPinId(), kind: "web", url, label: label?.trim() || shownAddress(url, false), ...(icon ? { icon } : {}) });
}

export function pinNote(project: string, note: string, label: string, emoji?: string | null): void {
  if (!note) return;
  addPin({ id: newPinId(), kind: "note", project, note, label: label.trim() || UNTITLED_NOTE, ...(emoji ? { emoji } : {}) });
}

export const { unpin, order: orderPins } = book;

export function toggleWebPin(url: string, label?: string, icon?: string | null): void {
  const existing = findWebPin(book.get(), url);
  if (existing) unpin(existing.id);
  else pinWeb(url, label, icon);
}

export function toggleNotePin(project: string, note: string, label: string, emoji?: string | null): void {
  const existing = findNotePin(book.get(), project, note);
  if (existing) unpin(existing.id);
  else pinNote(project, note, label, emoji);
}

export function dropNotePin(note: string): void {
  for (const pin of book.get()) if (pin.kind === "note" && pin.note === note) unpin(pin.id);
}

export function dropDevicePin(device: string): void {
  for (const pin of book.get()) if (pin.kind === "device" && pin.device === device) unpin(pin.id);
}

/** A removed extension's page, `detail` as the Extensions sheet names it. */
export function dropExtensionPin(detail: string): void {
  for (const pin of book.get()) if (pin.kind === "settings" && pin.route === `plugins/${encodeURIComponent(detail)}`) unpin(pin.id);
}
