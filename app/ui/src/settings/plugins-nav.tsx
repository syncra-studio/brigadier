import { Cursor, Phone, Plug, Plugin } from "../icons";
import { Mic } from "../icons/browser";
import { Grid } from "../icons/tab";
import { openSettingsRoute } from "./shell";

/* Extensions' addresses, and its extensions' looks. */

// "mcp": the page's MCP servers, a service's server among them.
export type Show = "all" | "service" | "skill" | "server" | "extension" | "mcp";

const PLUGINS = "plugins/";
/** What Extensions shows at Settings' `route`: a list (`skills`, `servers`, its first, or `browse`) or an item's key; null on any other page. */
export const pluginsAt = (route: string | null): string | null =>
  route !== null && `${route}/`.startsWith(PLUGINS) ? decodeURIComponent(route.slice(PLUGINS.length).split("/").at(-1)!) || "servers" : null;
/** The list an item was opened `from`, where its address says: `plugins/<list>/<key>`. */
export const pluginsFrom = (route: string): string | undefined => /^plugins\/(\w+)\/./.exec(route)?.[1];
export const pluginsRoute = (at: string, from?: string): string => (at === "servers" ? "plugins" : PLUGINS + (from ? `${from}/` : "") + encodeURIComponent(at));
/** Opens Extensions at a list or an item's key: in the main window, brought forward from a device's. */
export const openExtensions = (at = "servers", from?: string): void => openSettingsRoute(pluginsRoute(at, from));

const MOD_STYLE: Record<string, { icon: typeof Plugin; tone: string }> = {
  mockups: { icon: Grid, tone: "bg-group-pink" },
  voice: { icon: Mic, tone: "bg-group-pink" },
  "computer-use": { icon: Cursor, tone: "bg-group-blue" },
  simulators: { icon: Phone, tone: "bg-group-green" },
  connections: { icon: Plug, tone: "bg-group-teal" },
};
/** An extension's picture and colour, the same on its row, its page and its pinned tile. */
export const modStyle = (id: string) => MOD_STYLE[id] ?? { icon: Plugin, tone: "bg-group-orange" };
