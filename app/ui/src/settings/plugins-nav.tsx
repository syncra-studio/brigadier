import { Cursor, Phone, Plug, Plugin } from "../icons";
import { Mic } from "../icons/browser";
import { Grid } from "../icons/tab";
import { store } from "../onboarding/api";
import { openSettingsRoute } from "./shell";

/* What the Plugins sheet shows: open, its filter, the row opened in it, and whether it was asked for its Browse, which
 * the composer's Browse and add does. */

/** The one filter: everything, or one kind of it. */
export type Show = "all" | "plugin" | "skill" | "server";

export const sheet = store<{ open: boolean; detail: string | null; show: Show; browse: boolean }>({ open: false, detail: null, show: "all", browse: false });

/** Opens the sheet at a `plugins/<detail>` route, that row open and in view; `at` "catalog" brings Browse into view. */
export function openExtensionsSheet(route: string, at?: string, show: Show = "all"): void {
  const detail = route.startsWith("plugins/") ? decodeURIComponent(route.slice("plugins/".length)) : null;
  sheet.set({ open: true, detail, show, browse: at === "catalog" });
}

/** Opens the Plugins sheet, on Browse where asked: in the main window, brought forward from a device's. */
export function openExtensions(at?: "catalog"): void {
  openSettingsRoute("plugins", undefined, at);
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
