import type { AgentPlugin, Scope } from "../../../shared/plugins";
import type { Found } from "./plugins-browse";
import { type Entry, type Item, matches, type Plugins } from "./plugins";
import type { Show } from "./plugins-nav";

/*
 * What the Plugins page lists: one thing for each choice of the user's, however many library items are inside it. A
 * plugin holds its skills and servers, which are never listed a second time.
 */

type ThingKind = Exclude<Show, "all">;
export const KIND: Record<ThingKind, string> = { plugin: "Plugin", skill: "Skill", server: "Server" };

export type Thing = {
  /** The first library key of it, the same before and after it's added, so it's seen moving up. */
  id: string;
  kind: ThingKind;
  name: string;
  line: string;
  about: string;
  maker?: string | null;
  /** A server's address or command, a skill's folder. */
  source: string;
  logo?: string | null;
  icon?: string | null;
  on: boolean;
  scope: Scope;
  /** The library's items it covers; none for one to add. */
  items: Item[];
  /** What its one switch sets. */
  keys: string[];
  servers: { name: string; detail: string; item?: Item }[];
  /** `view` the key View reads it by. */
  skills: { name: string; line: string; view?: string }[];
  hooks: AgentPlugin["hooks"];
  agents: string[];
  entry?: Entry;
  found?: Found;
  plugin?: AgentPlugin;
};

export const plain = (detail: string) => detail.replace(/^https?:\/\//, "").replace(/\/$/, "");
/** An agent's own plugin is named for its folder: said as a name. */
const titled = (name: string) => name.charAt(0).toUpperCase() + name.slice(1).replaceAll("-", " ");
const sentence = (text: string) => text.trim().replace(/\.$/, "");
export const isAddress = (detail: string) => /^[a-z]+:\/\//.test(detail);

/** The user's things: agents' plugins, services with their skills, sets of skills, then what came by itself. */
export function thingsOf({ items, plugins = [], projects, catalog }: Plugins): Thing[] {
  const entries = catalog?.entries ?? [];
  const held = new Set(plugins.map((each) => each.name));
  const own = plugins.map((plugin): Thing => {
    const inside = items.filter((each) => each.plugin === plugin.name);
    const entry = entries.find((each) => inside.some((item) => item.catalog === each.id));
    return {
      id: plugin.key,
      kind: "plugin",
      name: entry?.name ?? titled(plugin.name),
      line: sentence(plugin.description) || entry?.line || "",
      about: plugin.description || entry?.about || "",
      maker: plugin.maker,
      source: "",
      logo: entry?.id,
      on: plugin.on,
      scope: plugin.scope,
      items: inside,
      keys: [plugin.key],
      servers: inside.map((item) => ({ name: item.name, detail: item.detail, item })),
      skills: plugin.skills.map((skill) => ({ ...skill, view: plugin.key })),
      hooks: plugin.hooks,
      agents: plugin.agents,
      plugin,
    };
  });
  const rest = items.filter((item) => !item.plugin || !held.has(item.plugin));
  const groups = Map.groupBy(rest, (item) => item.with ?? item.set ?? (item.kind === "server" && item.catalog ? item.catalog : item.key));
  const others = [...groups].map(([id, inside]): Thing => {
    const servers = inside.filter((each) => each.kind === "server");
    const skills = inside.filter((each) => each.kind === "skill");
    const first = servers[0] ?? skills[0]!;
    const kind = inside.length > 1 ? "plugin" : first.kind;
    const entry = entries.find((each) => each.id === (first.kind === "server" ? first.catalog : (first.with ?? (kind === "skill" ? first.catalog : null))));
    const group = kind === "plugin" && !servers.length;
    const repo = group && first.with?.includes("/") ? id : null;
    return {
      id: group ? `skillset:${id}` : first.key,
      kind,
      name: entry?.name ?? (group ? titled(id.split("/").pop()!) : first.name),
      line: entry?.line ?? (group ? skills.map((each) => each.name).join(", ") : sentence(first.description) || plain(first.detail)),
      about: entry?.about ?? (group ? "" : first.description),
      maker: entry?.maker ?? (repo && id.split("/")[0]),
      source: group ? (repo ? `https://github.com/${id}` : "") : first.detail,
      logo: entry?.id ?? (kind === "skill" ? first.catalog : null),
      icon: first.icon,
      on: inside.some((each) => each.on),
      // Skills found together can each be on in their own projects: said as all of those.
      scope: inside.every((each) => "all" in each.scope) ? { all: true } : { projects: projects.filter(({ id }) => inside.some((each) => worksIn(each.scope, id))).map(({ id }) => id) },
      items: inside,
      keys: [...new Set(inside.map((each) => (each.kind === "skill" && (each.with ?? each.set) ? `skillset:${each.with ?? each.set}` : each.key)))],
      servers: servers.map((item) => ({ name: item.name, detail: item.detail, item })),
      skills: skills.map((each) => ({ name: each.name, line: sentence(each.description), view: each.with || each.set ? `skillset:${each.with ?? each.set}` : each.key })),
      hooks: [],
      agents: first.agents,
      entry,
    };
  });
  const rank = { plugin: 0, skill: 1, server: 2 };
  return [...own, ...others].sort((a, b) => rank[a.kind] - rank[b.kind]);
}

const NEW = { on: true, scope: { all: true } as Scope, items: [], keys: [], hooks: [] };

/** One of Brigadier's own list, to add. */
export const entryThing = (entry: Entry, agents: string[]): Thing => ({
  ...NEW,
  id: `${entry.kind}:${entry.id}`,
  kind: entry.skills?.length ? "plugin" : entry.kind,
  name: entry.name,
  line: entry.line,
  about: entry.about,
  maker: entry.maker,
  source: entry.url ?? "",
  logo: entry.id,
  servers: entry.url ? [{ name: entry.name, detail: entry.url }] : [],
  skills: entry.kind === "skill" ? [{ name: entry.name, line: entry.line }] : (entry.skills ?? []),
  agents,
  entry,
});

/** One of the open lists', to add. */
export const foundThing = (found: Found, agents: string[]): Thing => {
  const name = !found.form ? found.name : "source" in found.form ? found.form.skill : found.form.name;
  return {
    ...NEW,
    id: `${found.kind}:${name}`,
    kind: found.kind,
    name: found.name,
    line: found.form ? sentence(found.description) || found.how : (found.why ?? ""),
    about: [found.description, found.form ? "" : found.why].filter(Boolean).join(" "),
    maker: found.publisher,
    source: found.mark,
    icon: found.icon,
    servers: found.kind === "server" && found.mark ? [{ name: found.name, detail: found.mark }] : [],
    skills: [],
    agents,
    found,
  };
};

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** What a plugin holds, in words. */
export const holds = ({ skills, servers }: Thing) => [skills.length && many(skills.length, "skill"), servers.length && many(servers.length, "server")].filter(Boolean).join(" and ");

/** The server in it that waits for the user, and why. */
export const needsYou = (thing: Thing) => (thing.on ? thing.servers.find(({ item }) => item?.on && (item.status === "needs_sign_in" || item.status === "cant_reach"))?.item : undefined);

export const worksIn = (scope: Scope, project: string) => "all" in scope || scope.projects.includes(project);
/** Where it works: one for a plugin of an agent's, else each item's own. */
export const scopesOf = (thing: Thing) => (thing.plugin ? [thing.plugin.scope] : thing.items.map((each) => each.scope));

export function scopeWords(scope: Scope, projects: Plugins["projects"]): string {
  if ("all" in scope) return "All projects";
  const known = projects.filter((each) => scope.projects.includes(each.id));
  return known.length === 1 ? `Only ${known[0]!.name}` : known.length ? `${known.length} projects` : "No project";
}

/** The part inside a plugin that the search means, where the plugin's own name doesn't say it. */
export function partOf(thing: Thing, query: string) {
  if (thing.kind !== "plugin" || !query.trim() || matches(query, thing.name)) return null;
  const skill = thing.skills.find((each) => matches(query, each.name)) ?? thing.skills.find((each) => matches(query, each.line));
  if (skill) return { word: "Skill inside", name: skill.name, line: skill.line };
  const server = thing.servers.find((each) => matches(query, each.detail));
  return server ? { word: "Server inside", name: plain(server.detail), line: "" } : null;
}

const found = (thing: Thing, query: string) =>
  matches(query, thing.name, thing.line, thing.about, thing.maker ?? "", KIND[thing.kind], ...thing.servers.flatMap((each) => [each.name, each.detail]), ...thing.skills.flatMap((each) => [each.name, each.line]));
/** Whether it shows: a search under Skills or Servers still finds a plugin by what is inside. */
export function fits(thing: Thing, show: Show, query: string): boolean {
  if (query && !found(thing, query)) return false;
  if (show === "all" || thing.kind === show) return true;
  if (thing.kind !== "plugin" || !query) return false;
  return show === "skill" ? thing.skills.some((each) => matches(query, each.name, each.line)) : thing.servers.some((each) => matches(query, thing.name, each.detail));
}

const WHEN: Record<string, string> = {
  SessionStart: "When a chat starts",
  SessionEnd: "When a chat ends",
  UserPromptSubmit: "When you send a message",
  PreToolUse: "Before a tool runs",
  PostToolUse: "After a tool runs",
  Stop: "When the agent is done",
  SubagentStart: "When a helper starts",
  SubagentStop: "When a helper is done",
  PreCompact: "Before a long chat is shortened",
  Notification: "When the agent asks for you",
  PermissionRequest: "When the agent asks to do something",
};
/** When a hook runs, in plain words; one Brigadier doesn't know keeps its own. */
export const whenOf = (event: string) => WHEN[event] ?? event;

/** What a pasted link, address, command or folder is; null when it's just words. */
export type Own = { kind: ThingKind; name: string; line: string; about: string; text: string; repo?: Repo };
/** `ref` and `path`: the version and folder a GitHub link names. */
export type Repo = { source: string; skill?: string; ref?: string; path?: string };
/** A folder the user picked. */
export const ownFolder = (text: string): Own => ({ kind: "skill", name: keyName(text.split(/[\\/]/).filter(Boolean).pop() ?? ""), line: "From this computer", about: "Copied from your folder into Brigadier's library.", text });
/** `sure`: typed where only one of these can stand, so any words with a space are a command. */
export function readOwn(typed: string, sure = false): Own | null {
  const text = typed.trim();
  const own = (kind: ThingKind, name: string, line: string, about: string, repo?: Own["repo"]): Own => ({ kind, name: keyName(name), line, about, text, repo });
  const command = () => {
    const words = text.split(/\s+/).slice(1).filter((word) => !word.startsWith("-") && !/^(run|dlx|exec)$/.test(word));
    const name = (words[0] ?? text.split(/\s+/)[0]!).split(/[\\/]/).pop()!.replace(/(.)@.*$/, "$1");
    return own("server", name, "Runs on this computer", "Your agents start it on this computer, with your permissions.");
  };
  if (/^(npx|uvx|bunx|pnpm|node|deno|python3?|docker)\s+\S/.test(text) || /^(~|\/|[a-z]:[\\/])\S*\s+\S/i.test(text)) return command();
  if (/^(~|\/|[a-z]:[\\/])\S*\w/i.test(text)) return own("skill", text.split(/[\\/]/).filter(Boolean).pop()!, "From this computer", "A folder with a skill in it, or a program that runs as a server.");
  const repo = /^(?:https?:\/\/)?(?:www\.)?(?:github\.com|skills\.sh)\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(.+?))?\/?$/.exec(sure && /^[\w.-]+\/[\w.-]+$/.test(text) ? `github.com/${text}` : text);
  if (repo) {
    const [, owner, name, rest] = repo;
    const source = `${owner}/${name}`;
    const [, ref, path] = /^(?:tree|blob)\/([^/]+)(?:\/(.+))?$/.exec(rest?.replace(/\/SKILL\.md$/, "") ?? "") ?? [];
    // An issue, a commit or a release isn't a folder to copy.
    if (rest && !ref && !/skills\.sh\//.test(text)) return null;
    const skill = (ref ? path : rest)?.split("/").pop();
    if (skill) return own("skill", skill, `From ${owner} on GitHub`, "Copied from the link into Brigadier's library.", { source, skill, ref, path });
    return own("plugin", name!, `From ${owner} on GitHub`, "Every skill the link holds, kept together as one plugin.", { source, ref });
  }
  if (sure && /^[^\s:]+\s+\S/.test(text)) return command();
  const host = /^https?:\/\/([\w.-]+)(?::\d+)?(?:[/?#]\S*)?$/.exec(text)?.[1];
  if (host) return own("server", host.replace(/^(mcp|www|api)\./, "").split(".")[0]!, "A server at your address", "Your agents reach it at the address you gave.");
  return null;
}
/** Whether it's plain words, fit for the public lists: an address or a command, even a mistyped one, may hold a key. */
export const justWords = (typed: string) => !/[:=?\\$@]|^[~/]|\.\w+\/|\s-/.test(typed.trim());
/** Letters, digits and dashes: what every agent takes as a name. */
export const keyName = (name: string) => name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "server";
export const ownThing = (own: Own, agents: string[]): Thing => ({
  ...NEW,
  ...own,
  id: `${own.kind}:${own.name}`,
  maker: own.repo?.source.split("/")[0],
  source: own.text,
  servers: own.kind === "server" ? [{ name: own.name, detail: own.text }] : [],
  skills: [],
  agents,
});
