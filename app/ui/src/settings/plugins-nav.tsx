import { useSyncExternalStore } from "react";

import { Cursor, Phone, Plug, Plugin } from "../icons";
import { Mic } from "../icons/browser";
import { Grid } from "../icons/tab";
import { store } from "../onboarding/api";
import { openInPlace } from "../sidebar/in-place";
import { openSettingsRoute } from "./shell";

/* What the Extensions sheet shows and the way to add it is on, which the composer's Browse and add set too. */

// "mcp": the main window's sheet's MCP servers, a service's server among them.
export type Show = "all" | "service" | "skill" | "server" | "extension" | "mcp";
export type Way = "catalog" | "folder" | "server" | "extension";
type View = { show: Show; add: Way | null };

let view: View = { show: "all", add: null };
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

export const useCapsView = () => useSyncExternalStore(subscribe, () => view);
export function setCapsView(change: Partial<View>): void {
  view = { ...view, ...change };
  for (const listener of listeners) listener();
}

/** The main window's Extensions sheet (plugins-sheet): open, and the detail of the `plugins/<detail>` route it shows. */
export const sheet = store<{ open: boolean; detail: string | null }>({ open: false, detail: null });
/** Opens the sheet at a `plugins` route, on Add's `way` where given; under Skills for a skill, else MCP servers unless it last
 *  showed Skills. The Library's pane takes it where it shows Extensions. */
export function openExtensionsSheet(route: string, way?: string): void {
  const detail = route.startsWith("plugins/") ? decodeURIComponent(route.slice("plugins/".length)) : null;
  const skill = detail?.startsWith("skill:") || (!detail?.startsWith("server:") && view.show === "skill");
  setCapsView({ add: (way as Way | undefined) ?? null, show: skill ? "skill" : "mcp" });
  if (!sheet.get().open && openInPlace("extensions", detail)) return;
  sheet.set({ open: true, detail });
}

/** Opens the Extensions sheet, on Add's `way` where given: in the main window, brought forward from a device's. */
export function openExtensions(way?: Way): void {
  openSettingsRoute("plugins", undefined, way);
}

const MOD_STYLE: Record<string, { icon: typeof Plugin; tone: string }> = {
  mockups: { icon: Grid, tone: "bg-group-pink" },
  voice: { icon: Mic, tone: "bg-group-pink" },
  "computer-use": { icon: Cursor, tone: "bg-group-blue" },
  simulators: { icon: Phone, tone: "bg-group-green" },
  connections: { icon: Plug, tone: "bg-group-teal" },
};
/** An extension's picture and colour, the same on its row, its page and its pinned tile. */
export const modStyle = (id: string) => MOD_STYLE[id] ?? { icon: Plugin, tone: "bg-group-orange" };
