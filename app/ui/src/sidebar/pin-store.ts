import { useEffect, useSyncExternalStore } from "react";

import { DEFAULT_PINS, PIN_WORDS, type AppPagePinId, type Pin, type Place, findNotePin, findPagePin, findPin, findWebPin, newPinId, pagePinId, samePlace } from "../../../shared/pins";
import { UNTITLED_NOTE } from "../../../shared/notes";
import { shownAddress } from "../browser/address";
import { showToast } from "../components/toast";
import { ask, useDaemonStatus } from "../daemon";

/*
 * The sidebar's pins as Rust keeps them (crates/cli/src/pins.rs): each add, remove and reorder shows at once and
 * reconciles by id as Rust answers. The tiles are sidebar/pins.tsx's.
 */

type Action = { args: string[]; change: (now: Pin[]) => Pin[]; out?: boolean };

let rev: number | null = null;
let rust: Pin[] = [...DEFAULT_PINS];
const pending: Action[] = [];
let shown: Pin[] = rust;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

function draw(): void {
  shown = pending.reduce((now, action) => action.change(now), rust);
  for (const listener of listeners) listener();
}

function land(reply: Record<string, any>): void {
  if (rev === null || (typeof reply.rev === "number" && reply.rev >= rev)) {
    rev = typeof reply.rev === "number" ? reply.rev : (rev ?? 0);
    if (Array.isArray(reply.pins)) rust = reply.pins as Pin[];
  }
  draw();
}

/** Reads Rust's pins again: one it changed on its own. */
export const readPins = () => ask({ op: "run", args: ["pins"] }, (reply) => reply.ok && land(reply));
// A change landed in one window: the others read Rust's again, as localStorage's write reaches them.
const CHANGED = "pins.changed";

function pump(): void {
  const action = pending[0];
  if (!action || action.out) return;
  action.out = true;
  ask({ op: "run", args: ["pins", ...action.args] }, (reply) => {
    if (pending[0] !== action) return;
    if (reply.error === "disconnected") return void (action.out = false);
    pending.shift();
    if (reply.ok) (land(reply), localStorage.setItem(CHANGED, String(rev)));
    else (draw(), showToast(PIN_WORDS.failed(String(reply.error ?? "it failed")), { tone: "error" }), readPins());
    pump();
  });
}

function act(action: Action): void {
  pending.push(action);
  draw();
  pump();
}

export const usePins = (): Pin[] => useSyncExternalStore(subscribe, () => shown);
export { findNotePin, findPagePin, findWebPin };

/** Reads the pins once Rust is there and again on focus: the sidebar's, and Settings' for its pin entries. */
export function usePinsFromRust(): void {
  const { daemon } = useDaemonStatus();
  useEffect(() => {
    if (!daemon) return;
    readPins();
    pump();
    const onFocus = () => pending.length === 0 && readPins();
    const onChanged = (event: StorageEvent) => event.key === CHANGED && onFocus();
    window.addEventListener("focus", onFocus);
    window.addEventListener("storage", onChanged);
    return () => (window.removeEventListener("focus", onFocus), window.removeEventListener("storage", onChanged));
  }, [daemon]);
}

function addPin(pin: Pin): void {
  act({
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
  const existing = findPin(shown, place);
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

export const unpin = (id: string) => act({ args: ["remove", id], change: (now) => now.filter((each) => each.id !== id) });

export function orderPins(ids: string[]): void {
  const rank = (id: string) => {
    const at = ids.indexOf(id);
    return at < 0 ? ids.length : at;
  };
  act({ args: ["order", ...ids], change: (now) => now.toSorted((a, b) => rank(a.id) - rank(b.id)) });
}

export function toggleWebPin(url: string, label?: string, icon?: string | null): void {
  const existing = findWebPin(shown, url);
  if (existing) unpin(existing.id);
  else pinWeb(url, label, icon);
}

export function toggleNotePin(project: string, note: string, label: string, emoji?: string | null): void {
  const existing = findNotePin(shown, project, note);
  if (existing) unpin(existing.id);
  else pinNote(project, note, label, emoji);
}

export function dropNotePin(note: string): void {
  for (const pin of shown) if (pin.kind === "note" && pin.note === note) unpin(pin.id);
}

export function dropDevicePin(device: string): void {
  for (const pin of shown) if (pin.kind === "device" && pin.device === device) unpin(pin.id);
}

/** A removed extension's page, `detail` as the Extensions sheet names it. */
export function dropExtensionPin(detail: string): void {
  for (const pin of shown) if (pin.kind === "settings" && pin.route === `plugins/${encodeURIComponent(detail)}`) unpin(pin.id);
}

/** A PR its host says isn't there. */
export function dropPrPin(ref: string): void {
  for (const pin of shown) if (pin.kind === "pr" && pin.ref.toLowerCase() === ref.toLowerCase()) unpin(pin.id);
}
