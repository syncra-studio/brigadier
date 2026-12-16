// What a session drew on, from its thread's rows, as the desktop's Sources card and the phone's sheet list it [D153 D154].
import type { Item } from "../thread";

type Source = { kind: "link"; url: string } | { kind: "server" | "skill"; name: string };

const URLS = /https?:\/\/[^\s<>()"'`\]|]+/g;

/**
 * The links it fetched, the ones its searches found and the ones its answers cite, then the plugins it called (an MCP
 * server's tools, a skill), each once, first seen first.
 * shortcut: only the rows the view holds (the newest 2000 and any paged in); have Rust keep the list if older ones must count.
 */
export function sourcesOf(items: readonly Item[]): Source[] {
  const links = new Set<string>();
  const plugins = new Map<string, "server" | "skill">();
  const add = (text: string) => text.match(URLS)?.forEach((url) => links.add(url.replace(/[.,;:!?]+$/, "")));
  for (const item of items) {
    // A directive to Brigadier (`brigadier:mockup+…`, one word) holds pages to show, not ones it cites.
    if (item.kind === "message" && item.role === "assistant") add(item.text.replace(/\bbrigadier:\S+/g, ""));
    if (item.kind !== "tool") continue;
    // Brigadier's own tools aren't a plugin.
    if (item.server && item.server !== "brigadier") plugins.set(item.server, "server");
    else if (!item.server && item.step === "skill" && item.name) plugins.set(item.name, "skill");
    if (item.step === "web") add(/^https?:\/\//.test(item.input) ? item.input : item.output);
  }
  return [...[...links].map((url) => ({ kind: "link" as const, url })), ...[...plugins].map(([name, kind]) => ({ kind, name }))];
}

/** "example.com/docs/x": a link without its scheme, www and trailing slash. */
export const shownLink = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
