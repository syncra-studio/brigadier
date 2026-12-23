// What a session drew on, from its thread's rows, as the desktop's Sources card and the phone's sheet list it [D153 D154].
import type { Item, Turn } from "../thread";
import { plural } from "../words";

/** A page a turn drew on, by Rust: `cited`, its reply gives the link; else the agent only opened it. */
export type PageSource = { url: string; title?: string; snippet?: string; cited?: boolean };
export type Plugin = { kind: "server" | "skill"; name: string };

const URLS = /https?:\/\/[^\s<>()"'`\]|]+/g;

/** The links the replies give, apart from the pages the agent only opened or found: never that a page backs a sentence. */
export const SOURCE_WORDS = { title: "Sources", reply: "Sources of this reply", all: "Show the whole chat's sources", cited: "In the reply", citedAll: "In the replies", opened: "Also opened", others: "Also opened or found" } as const;
export const sourcesWords = (count: number) => plural(count, "source");

/** "example.com/docs/x": a link without its scheme, www and trailing slash. */
export const shownLink = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
/** "example.com": the site a link is on. */
export const siteOf = (url: string) => shownLink(url).split(/[/?#]/, 1)[0]!;

/**
 * The pages its turns drew on, those its replies give first, then the other links it fetched, its searches found and its
 * answers name, then the plugins it called (an MCP server's tools, a skill), each once, first seen first.
 * shortcut: only the rows the view holds (the newest 2000 and any paged in); have Rust keep the list if older ones must count.
 */
export function sourcesOf(items: readonly Item[], turns: readonly Turn[] = []): { cited: PageSource[]; others: PageSource[]; plugins: Plugin[] } {
  const links = new Map<string, PageSource>();
  const plugins = new Map<string, Plugin>();
  const page = (source: PageSource) => {
    const key = shownLink(source.url.replace(/#.*$/, ""));
    const had = links.get(key);
    if (!had || (source.cited && !had.cited)) links.set(key, { ...had, ...source });
  };
  for (const turn of turns) turn.sources?.forEach(page);
  const add = (text: string) => text.match(URLS)?.forEach((url) => page({ url: url.replace(/[.,;:!?]+$/, "") }));
  for (const item of items) {
    // A directive to Brigadier (`brigadier:mockup+…`, one word) holds pages to show, not ones it cites.
    if (item.kind === "message" && item.role === "assistant") add(item.text.replace(/\bbrigadier:\S+/g, ""));
    if (item.kind !== "tool") continue;
    // Brigadier's own tools aren't a plugin.
    if (item.server && item.server !== "brigadier") plugins.set(item.server, { kind: "server", name: item.server });
    else if (!item.server && item.step === "skill" && item.name) plugins.set(item.name, { kind: "skill", name: item.name });
    if (item.step === "web") add(/^https?:\/\//.test(item.input) ? item.input : item.output);
  }
  const all = [...links.values()];
  return { cited: all.filter((source) => source.cited), others: all.filter((source) => !source.cited), plugins: [...plugins.values()] };
}
