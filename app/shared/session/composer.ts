import { useEffect, useSyncExternalStore } from "react";
import { dropSent } from "../a2ui/use-surface";
import type { Draft } from "../draft";
import type { Overnight } from "../rows";
import { store } from "../store";
import type { ModelRow } from "./model";
import { type Connections, gainsLoses } from "../words";
import { commandGroup, fuzzyMatch } from "../menus";

// The composer's words, and the small formatting that picks them, for both apps [D58, D103]; each app draws them.

/** How the agent's actions are approved. The words are the apps'; the level is Rust's. */
export type PermissionLevel = "ask" | "auto" | "full";
export const LEVEL_WORDS: { level: PermissionLevel; label: string; detail: string }[] = [
  { level: "ask", label: "Ask", detail: "Asks before edits and commands" },
  { level: "auto", label: "Auto", detail: "Works on its own, asks before risky actions" },
  { level: "full", label: "Full access", detail: "Unrestricted access to the internet and all your files" },
];
/** The levels menu's question, and its line where the folder isn't trusted. */
export const LEVEL_MENU = { question: "How should the agent’s actions be approved?", untrusted: "This folder isn't trusted, so chats here ask first. Change it in the project's settings." } as const;
/** Full access's confirm and what it reaches, capitalised as its picker row. */
export const FULL_ACCESS_WORDS = { title: "Turn on Full access?", body: "Agents can use all of these without asking.", confirm: "Turn on Full access", reaches: ["Files", "Commands", "Internet"] } as const;

/** A session's row with what its next turn runs at, by the rule send uses [D129, D166, D225]. */
export type LevelRow = ModelRow & {
  levels?: PermissionLevel[];
  /** Null when the agent has no levels, or can't run at the one picked (`level_refused` says why). */
  level?: PermissionLevel | null;
  level_refused?: string | null;
  held?: boolean;
  /** The last level pick Rust took, by the app's op id [D30]. */
  level_op?: string | null;
};

/** "xhigh" → "Extra high", "medium" → "Medium". */
export function effortLabel(effort: string): string {
  return effort === "xhigh" ? "Extra high" : effort.charAt(0).toUpperCase() + effort.slice(1);
}

/** Brigadier's own tools, in the `/` and + menus' order, each with its line. */
export const TOOL_LINES: [id: string, line: string][] = [
  ["computer", "Use the apps on your Mac"],
  ["browser", "Open pages, click and type in Brigadier's browser"],
  ["mockup", "Draw live mockups on a canvas you can point at and play"],
  ["image", "Make or edit a picture"],
  ["research", "Search and read the web, with sources"],
  ["workers", "Split the job across workers in parallel"],
];
export const WINDOWS_COMPUTER_TOOL_LINE = "Use the apps on this computer";

/** The `/` menu's headings by kind, and what the menus say while empty. */
export const KIND_HEADINGS = { command: "Commands", tool: "Tools", skill: "Skills", mcp: "MCP servers", prompt: "MCP prompts" } as const;
export const MENU_NOTES = { searching: "Searching…", noResults: "No results", loading: "Loading…", noCommands: "No commands" } as const;

/** A `/` row's heading: its kind's, or another agent's that runs there [D54]. */
export const commandHeading = (command: { kind: keyof typeof KIND_HEADINGS; library?: boolean; from?: string }) => (command.from ? `From ${command.from} · runs there` : KIND_HEADINGS[commandGroup(command)]);

/** The /new and /overnight commands' words; /new is also typed /clear [D54]. */
export const NEW_SESSION_WORDS = { label: "/new", description: "Send the message as a new chat, and stay here", aliases: ["clear", "reset"] };

/** Brigadier's own controls in every chat's `/` list: each opens its own, the CLI's text never sent [D54]. */
export const OWN_COMMANDS = [
  { name: "model", description: "Choose the model" },
  { name: "effort", description: "Choose the model's effort" },
  { name: "fast", description: "Turn Fast on or off" },
  { name: "permissions", description: "Choose the permission level" },
  { name: "rename", description: "Rename this chat" },
  { name: "mcp", description: "This chat's MCP servers and their connections" },
  { name: "resume", description: "Open another chat" },
] as const;
export type OwnCommand = (typeof OWN_COMMANDS)[number]["name"];
/** Brigadier's own as `/` rows, each run at once by its composer (`own:<name>`). */
export const ownRows = () => OWN_COMMANDS.map(({ name, description }) => ({ id: `own:${name}`, kind: "command" as const, label: `/${name}`, description, instant: true }));
/**
 * A message typed as one of Brigadier's own commands and sent without picking it: its control runs, the CLI never gets
 * its text [D54]. Its name (`new` for /new, /clear and /reset) and the words after it, which stay in the field.
 */
export function ownTyped(parts: readonly unknown[]): { name: OwnCommand | "new"; rest: string } | null {
  if (!parts.every((part) => typeof part === "string")) return null;
  const [, word = "", rest = ""] = /^\s*\/(\S+)\s*([\s\S]*)$/.exec(parts.join("")) ?? [];
  const name = ["new", "clear", "reset"].includes(word) ? "new" : OWN_COMMANDS.find((each) => each.name === word)?.name;
  return name ? { name, rest: rest.trim() } : null;
}
/** `/mcp`'s list (item 904). */
export const SERVERS_WORDS = { title: "MCP servers", empty: "This chat has no MCP servers.", off: "Off" } as const;
/** A server's connection as the chat uses it, as Plugins says one: agent · profile, then host · source. */
export type ChatServer = { name: string; agent: string; profile: string; host?: string | null; source?: string | null; on: boolean };
export const OVERNIGHT_WORDS = { label: "/overnight", description: "Finish the job while you’re away" } as const;

/** The field, its footer and Send. */
export const COMPOSER_WORDS = {
  placeholder: "Do anything",
  shell: "Shell command",
  shellPlaceholder: "Run a command",
  add: "Add files and more",
  send: "Send message",
  queue: "Queue",
  stop: "Stop",
  resume: "Resume",
  run: "Run",
  runNow: "Run command",
  runAfter: "Run when the turn ends",
  reconnecting: "Reconnecting…",
  uploading: "Files uploading…",
  noImages: "This model does not support image inputs. Try a different model",
  attaching: "Attaching…",
  couldntAttach: "Couldn't attach this file",
} as const;
export const sendTo = (name: string) => `Send to ${name}`;
/** A message or new chat sent with no connection, delivered once its computer is back [D98]. */
export const waitingFor = (computer: string) => `Waiting for ${computer || "your computer"}`;
export const messageTo = (name: string) => `Message ${name}`;

/** The queue card's lines. */
export const QUEUE_WORDS = {
  paused: "Queue paused because you interrupted",
  notAdded: "Not added",
  maybeNotAdded: "May not have been added",
  addAgain: "Add again",
  label: "Message queue",
  list: "Queued messages",
  actions: "Queued message actions",
  deleteMessage: "Delete queued message",
  deleteCommand: "Delete queued command",
  steer: "Steer",
  steerTip: "Submit without interrupting the model",
  sendNow: "Send now",
  sendNowTip: "Send it now, as the next turn",
  notReady: "The agent wasn't ready to take it. It goes when the turn ends.",
  /** A row Claude was handed at a step's end: the agent's now [D75 T2]. */
  handed: "Handed to the agent · goes in at its next step",
  /** One of the agent's own commands picked mid-turn [D60]. */
  command: "Runs when this turn ends",
} as const;

/** The model picker's notes; its agent not set up, by why. */
export const MODEL_WORDS = {
  title: "Model",
  account: "Account",
  /** While another login's connections are read, before its "Switch to X?" [D225]. */
  checking: "Checking its connections…",
  noneListed: "No models listed yet",
  noEfforts: "No effort levels",
  search: "Search models",
  favorites: "Favorites",
  noFavorites: "Star a model and it shows here.",
  star: "Add to favorites",
  unstar: "Remove from favorites",
  inUse: "In use",
  older: "Older",
  effort: "Effort",
  defaultEffort: "Default",
  fast: "Fast",
} as const;
export const notSetUp = (label: string, unavailable?: string | null) =>
  unavailable === "install" ? `${label} isn't installed. Install it and its models show here.` : `${label} isn't signed in. Sign in and its models show here.`;
export const noMatch = (needle: string) => `No models match “${needle}”`;
export const noFast = (name: string) => `${name} has no fast tier`;
/** The effort menu's heading. */
export const effortFor = (name: string) => `Effort for ${name}`;
/** A chip's tip: the agent, and how much of it its tightest limit has used. */
export const agentUsed = (label: string, used: number | null) => (used === null ? label : `${label}: ${used}% used`);
export const showOlder = (hidden: number) => `Older models · ${hidden}`;
/** Another agent picked while a turn runs: it takes over from the hand-off as the turn ends [D98]. */
export const afterTurn = (name: string) => `${name} next turn`;
/**
 * "Switch to X?": the chat goes on with another agent, or another login; `fork`: the same with Fork's words
 * [D90, D162, D1071]. `connections`: what another login's servers and connectors change, said first [D225].
 */
export const switchAsk = (name: string, fork = false, connections?: Connections | null) => {
  const change = gainsLoses(connections);
  return {
    title: fork ? `Fork to ${name}?` : `Switch to ${name}?`,
    description: fork
      ? `The fork goes on with ${name} in a new conversation, and it gets everything up to this answer.`
      : `The chat goes on with ${name} in a new conversation, and it gets everything so far, so nothing is lost.${change ? ` Its connections differ: there the chat ${change}.` : ""}`,
    confirm: fork ? "Fork" : "Switch",
  };
};

/** A message on its way that failed: `maybe`, a host was asked, so it may have gone. */
export const failedWords = (maybe: boolean, why: string) => `${maybe ? "May have been sent" : "Not sent"} · ${why}`;
/** A queued message Rust couldn't send; one to a worker can go to the session instead; a widget's response can only be deleted. */
export const stuckWords = (error: string, toWorker: boolean, widget = false) =>
  `Not sent: ${error.replace(/\.+$/, "")}. ${widget ? "Delete it to go on." : toWorker ? "Edit it, delete it or send it to the chat instead." : "Edit or delete it to go on."}`;

/** The queued row Rust couldn't send; a widget's response refused drops the edits it sent. */
export function useStuck<Q extends { id: string; error?: string }>(items: readonly Q[] | undefined) {
  const stuck = items?.find((each) => each.error);
  useEffect(() => void (stuck && dropSent(stuck.id)), [stuck?.id]);
  return stuck;
}

/** Delete's reply: a widget's response taken out of the queue drops the edits it sent. */
export const forgetQueued = (qid: string) => (reply: Record<string, unknown>) => void (reply.ok && !reply.gone && dropSent(qid));

/** Send while the queue is paused. */
export const pausedWords = (count: number) => ({
  title: "Send message?",
  body: `The queue is paused. ${count === 1 ? "One message waits" : `${count} messages wait`} until you resume it. Send this one now, or keep it in the queue with them.`,
  cancel: "Keep paused",
  confirm: "Send now",
});

const plural = (count: number, one: string, many: string) => (count === 1 ? one : `${count} ${many}`);

/** What rides with a queued message's text: "Image attachment", "Pasted text", "3 images", "2 files"… or nothing. */
export function attached(draft: Draft): string | null {
  const chips = draft.parts.filter((part) => typeof part !== "string" && (part.kind === "image" || part.kind === "paste"));
  const images = chips.filter((chip) => typeof chip !== "string" && chip.kind === "image").length;
  const total = chips.length + (draft.attachmentIds?.length ?? 0);
  if (total === 0) return null;
  if (images === total) return plural(total, "Image attachment", "images");
  if (total === 1 && chips.length === 1) return "Pasted text";
  return plural(total, "1 file", "files");
}

/** "PDF", "PNG image", "Text": what a file's tile says under its name. */
export function kindOf(name: string, mime: string): string {
  if (mime === "application/pdf") return "PDF";
  const extension = name.includes(".") ? name.split(".").pop()?.toUpperCase() : undefined;
  if (mime.startsWith("image/")) return extension ? `${extension} image` : "Image";
  if (mime.startsWith("text/")) return extension ? `${extension} text` : "Text";
  return extension ? `${extension} file` : "File";
}

export { baseName } from "../files";

/** Overnight's pill and rail, and the last questions before it. */
export const NIGHT_WORDS = {
  pill: "Overnight",
  on: "Overnight: it asks what it needs, then finishes the job on Full access while you’re away",
  off: "Turn Overnight off",
  back: "I’m back: end the night",
  imBack: "I’m back",
  beforeYouGo: "Before you go",
  starts: "The night starts once you answer. What you skip, it decides.",
} as const;

export type NightAct = "on" | "off";
type Taken = { op: string; act: NightAct; at: number };
/** Each session's last Overnight act, by its op id, till the row's `overnight_op` reaches it [D30]. */
export const nightActs = store<ReadonlyMap<string, Taken>>(new Map());
export function putNightAct(id: string, entry: Taken | null): void {
  const next = new Map(nightActs.get());
  if (entry) next.set(id, entry);
  else next.delete(id);
  nightActs.set(next);
}
/** What the session's overnight is, null off: its last act (`mine`) until the row has it (`landed`). */
export function nightShown(now: Overnight | null, mine: Taken | undefined, landed: boolean): Overnight | null {
  if (!mine || landed) return now;
  if (mine.act === "off") return null;
  return { ...now, state: "asking" };
}

/** What the session's overnight is, null off: the user's last act until the row has it. */
export function useOvernight(id: string, row: { overnight?: Overnight | null; overnight_op?: string | null } | undefined): Overnight | null {
  const mine = useSyncExternalStore(nightActs.subscribe, () => nightActs.get().get(id));
  const landed = mine !== undefined && row?.overnight_op === mine.op;
  useEffect(() => {
    if (landed) putNightAct(id, null);
  }, [landed, id]);
  return nightShown(row?.overnight ?? null, mine, landed);
}

/** The field's words while Overnight is on; `asked`: its turn's questions are there already, waiting or answered. */
export const nightPlaceholder = (now: Overnight | null, busy: boolean, asked: boolean) =>
  now === null ? undefined : now.state === "night" ? "Working while you’re away" : now.state === "asking" && busy && !asked ? "It asks its last questions next" : "Anything else before you go?";

/** The night strip's step after its time, its agent's own work aside. */
export const nightStep = ({ step }: Overnight) => (step === "try" ? " · trying it out" : step === "fix" ? " · fixing what that found" : "");

/** A menu row's name in runs, those of the letters the query matched marked `hit`, for both apps' MatchedText; null, no match. */
export function matchedRuns(text: string, query: string): { from: number; text: string; hit: boolean }[] | null {
  const match = query ? fuzzyMatch(text, query) : null;
  if (!match) return null;
  const hit = new Set(match.at);
  const runs: { from: number; text: string; hit: boolean }[] = [];
  Array.from(text).forEach((letter, index) => {
    const last = runs.at(-1);
    if (last && last.hit === hit.has(index)) last.text += letter;
    else runs.push({ from: index, text: letter, hit: hit.has(index) });
  });
  return runs;
}
