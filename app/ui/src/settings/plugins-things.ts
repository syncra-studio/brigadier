import type { Addon, Part } from "../../../shared/plugins";
import type { Found } from "./plugins-browse";
import { type Entry, matches, type Scope } from "./plugins";
import type { Show } from "./plugins-nav";

/* What the Add-ons page draws: each add-on as Rust has it, and one to add in the same shape. */

type ThingKind = Exclude<Show, "all">;
export const KIND: Record<ThingKind, string> = { plugin: "Plugin", skill: "Skill", server: "Server" };

/** An add-on; one not had yet has `isNew`, and what it's added from. */
export type Thing = Addon & { isNew?: boolean; entry?: Entry; found?: Found; own?: Own };

export const plain = (detail: string) => detail.replace(/^https?:\/\//, "").replace(/\/$/, "");
const sentence = (text: string) => text.trim().replace(/\.$/, "");
export const isAddress = (detail: string) => /^[a-z]+:\/\//.test(detail);
/** A server by its address's host, or the command that starts it. */
export const hostOf = (detail: string) => (isAddress(detail) ? plain(detail).split("/")[0]! : detail);

/** What is in it now, without what was taken out. */
export const partsOf = (thing: Thing) => thing.parts.filter((part) => !part.removed);
/** Off too while every part is. */
export const isOn = (thing: Thing) => thing.on && (partsOf(thing).length === 0 || partsOf(thing).some((part) => part.on));
/** "7 of 10 on", while only some of it is. */
export function someOn(thing: Thing): string | null {
  const parts = partsOf(thing);
  const on = parts.filter((part) => part.on).length;
  return thing.on && on > 0 && on < parts.length ? `${on} of ${parts.length} on` : null;
}
/** The server in it that waits for the user. */
export const needsYou = (thing: Thing) => (thing.on ? partsOf(thing).find((part) => part.on && part.item && (part.status === "needs_sign_in" || part.status === "cant_reach")) : undefined);
export const partName = (part: Part) => (part.kind === "server" && part.detail ? hostOf(part.detail) : part.name);

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** What it is and holds, in words: "Plugin with 9 skills and 1 server". */
export function holds(thing: Thing): string {
  const skills = partsOf(thing).filter((part) => part.kind === "skill").length;
  const servers = partsOf(thing).length - skills;
  const inside = [thing.kind !== "skill" && skills && many(skills, "skill"), thing.kind === "plugin" && servers && many(servers, "server")].filter(Boolean).join(" and ");
  return `${KIND[thing.kind]}${inside && ` with ${inside}`}`;
}

/** Whether it shows: under Skills, a server that holds some too; a search finds it by what is inside. */
export const fits = (thing: Thing, show: Show, query: string, can = "") =>
  (show === "all" || thing.kind === show || (show === "skill" && thing.kind === "server" && partsOf(thing).some((part) => part.kind === "skill"))) &&
  matches(query, can, thing.name, thing.line, thing.about, thing.maker ?? "", ...thing.parts.flatMap((part) => [part.name, part.line, part.detail]));

export const worksIn = (scope: Scope, project: string) => "all" in scope || scope.projects.includes(project);

const PART: Omit<Part, "key" | "kind" | "name" | "line" | "detail"> = { on: true, removed: false, view: null, item: null, status: null, sign_in: null, signed_in: null, repo: false };
const NEW = { maker: null, version: null, catalog: null, icon: null, group: "other" as const, on: true, scope: { all: true } as Scope, agents: null, parts: [] as Part[], hooks: [], only: null, removed: false, isNew: true };
const server = (name: string, detail: string): Part => ({ ...PART, key: `server:${name}`, kind: "server", name, line: "", detail });
const skill = (name: string, line: string): Part => ({ ...PART, key: `skill:${name}`, kind: "skill", name, line, detail: "" });

/** One of Brigadier's own list, to add. */
export const entryThing = (entry: Entry): Thing => ({
  ...NEW,
  key: `catalog:${entry.id}`,
  kind: entry.skills?.length ? "plugin" : entry.kind,
  name: entry.name,
  line: entry.line,
  about: entry.about,
  maker: entry.maker,
  catalog: entry.id,
  group: entry.group,
  parts: [...(entry.url ? [server(entry.name, entry.url)] : []), ...(entry.skills ?? []).map((each) => skill(each.name, each.line))],
  entry,
});

/** One of the open lists', to add. */
export const foundThing = (found: Found): Thing => ({
  ...NEW,
  key: `found:${found.key}`,
  kind: found.kind,
  name: found.name,
  line: found.form ? sentence(found.description) || found.how : (found.why ?? ""),
  about: [found.description, found.form ? "" : found.why].filter(Boolean).join(" "),
  maker: found.publisher,
  icon: found.icon ?? null,
  parts: found.kind === "server" && found.mark ? [server(found.name, found.mark)] : [],
  found,
});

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

/** Each of its hooks once, as two agents' copies of it can word its command apart, and the agents it runs in where not in all of them. */
export function hooksOf(thing: Thing): { event: string; command: string; only: string | null }[] {
  const nth = new Map<string, number>();
  const same = Map.groupBy(thing.hooks, (hook) => {
    const own = `${hook.event} ${hook.agent}`;
    nth.set(own, (nth.get(own) ?? 0) + 1);
    return `${hook.event} ${nth.get(own)}`;
  });
  return [...same.values()].map((each) => ({ event: each[0]!.event, command: each[0]!.command, only: each.some((hook) => hook.everywhere) ? null : [...new Set(each.map((hook) => hook.agent))].join(" and ") }));
}

/** What a pasted link, address, command or folder is; null when it's just words. */
export type Own = { kind: ThingKind; name: string; line: string; about: string; text: string; repo?: Repo };
/** `ref` and `path`: the version and folder a GitHub link names. */
export type Repo = { source: string; skill?: string; ref?: string; path?: string };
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
/** What was pasted or filled in, to add. */
export const ownThing = (own: Own): Thing => ({ ...NEW, ...own, key: `own:${own.name}`, parts: own.kind === "server" ? [server(own.name, own.text)] : [], own });
