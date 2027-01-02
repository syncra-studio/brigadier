import { Cursor, Phone, Plug } from "../icons";
import { Mic } from "../icons/browser";
import { Shapes } from "../icons/pins";
import { Grid } from "../icons/tab";
import { store } from "../onboarding/api";
import { openSettingsRoute } from "./shell";

/* Add-ons' addresses, and the looks of Brigadier's own. */

/** The one filter: everything, or one kind of it. */
export type Show = "all" | "plugin" | "skill" | "server";
const SHOWS: readonly string[] = ["plugin", "skill", "server"];
/** What Add-ons shows: its filter, and the row open in it. */
export type At = { show: Show; detail: string | null };

/** What Add-ons shows at Settings' `route`, `plugins/<filter>/<row>` with either left out; null on any other page. */
export function pluginsAt(route: string | null): At | null {
  const [page, ...rest] = (route ?? "").split("/");
  if (page !== "plugins") return null;
  const show = SHOWS.includes(rest[0]!) ? (rest.shift() as Show) : "all";
  return { show, detail: rest.map(decodeURIComponent).join("/") || null };
}
export const pluginsRoute = ({ show = "all", detail = null }: Partial<At>): string => ["plugins", ...(show === "all" ? [] : [show]), ...(detail === null ? [] : [encodeURIComponent(detail)])].join("/");

/** Asked to show its Browse, till it has come into view. */
export const toBrowse = store(false);
/** Opens Add-ons as `at` has it, or on Browse: in the main window, brought forward from a device's. */
export const openExtensions = (at: Partial<At> | "browse" = {}): void => (at === "browse" ? openSettingsRoute("plugins", undefined, at) : openSettingsRoute(pluginsRoute(at)));

const MOD_STYLE: Record<string, { icon: typeof Shapes; tone: string }> = {
  mockups: { icon: Grid, tone: "bg-group-pink" },
  voice: { icon: Mic, tone: "bg-group-pink" },
  "computer-use": { icon: Cursor, tone: "bg-group-blue" },
  simulators: { icon: Phone, tone: "bg-group-green" },
  connections: { icon: Plug, tone: "bg-group-teal" },
};
/** One of Brigadier's own's picture and colour, the same on its row, its page and its pinned tile. */
export const modStyle = (id: string) => MOD_STYLE[id] ?? { icon: Shapes, tone: "bg-group-orange" };
