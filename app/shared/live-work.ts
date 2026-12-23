// Steps that use the browser, an app or a simulator, which a card shows as they run and one row once they're done: which
// steps those are, and their words. Drawing is each app's own.
import type { Item } from "./thread";

export type Surface = "browser" | "computer" | "sim";
export type ToolStep = Extract<Item, { kind: "tool" }>;

// `brigadier browser|computer|sim <verb> …` where a command starts, never as another command's words (a grep for it).
const CALL = /(?:^|[;&|(\n]|\s-l?c ['"])\s*(?:\S*\/)?brigadier\s+(browser|computer|sim)\s+([a-z][\w-]*)([^\n;&|]*)/;
// Verbs that use nothing on screen: lists, help and settings.
const ASIDE = /^(?:help|tabs|list|status|credentials|subprofile|apps|install|setup|licence|download)$/;

const lineOf = (item: ToolStep) => item.command ?? item.input;

/** What a step uses, with its verb and what follows it; null for any other step. */
export function using(item: Item): { surface: Surface; verb: string; rest: string } | null {
  if (item.kind !== "tool") return null;
  const found = CALL.exec(lineOf(item));
  if (!found || ASIDE.test(found[2]!) || /\s--help\b/.test(found[3]!)) return null;
  return { surface: found[1] as Surface, verb: found[2]!, rest: found[3]!.trim() };
}

/** A run's steps parted by what they use, plain ones under null, the part that worked last at the end; null when none uses
 * anything. A thought goes with the step after it, or the last one. */
export function partSteps(members: readonly Item[]): { surface: Surface | null; steps: Item[] }[] | null {
  const parts = new Map<Surface | null, Item[]>();
  let thoughts: Item[] = [];
  for (const item of members) {
    if (item.kind === "reasoning") {
      thoughts.push(item);
      continue;
    }
    const surface = using(item)?.surface ?? null;
    const steps = [...(parts.get(surface) ?? []), ...thoughts, item];
    thoughts = [];
    parts.delete(surface);
    parts.set(surface, steps);
  }
  const out = [...parts].map(([surface, steps]) => ({ surface, steps }));
  out.at(-1)?.steps.push(...thoughts);
  return out.some((part) => part.surface) ? out : null;
}

// A verb's forms as [plain, -ing, -ed]. A doubled last letter is marked with +, an irregular past follows its slash.
const VERBS =
  "add adjust allow apply ask book/booked browse build/built capture change check choose/chose clear click close collect compare complete confirm connect copy count create delete download drag+ edit empty enter exercise expand explore fetch fill find/found finish fix follow get+/got go/went grab+ handle hide/hid hover import inspect install interact keep/kept launch list load locate log+ look make/made measure move navigate open paste pause play pick press preview publish read/read record refresh reload remove rename reopen reproduce rerun+/reran reset+/reset resize restart retry return review rotate run+/ran save scan+ screenshot scroll search see/saw select send/sent set+/set show/showed sign shut+/shut sort start stop+ submit swipe switch take/took tap+ test toggle tour trigger try turn type update upload use verify view visit wait walk watch write/wrote zoom";
const FORMS = new Map<string, [string, string, string]>();
for (const word of VERBS.split(" ")) {
  const [marked, past] = word.split("/") as [string, string?];
  const plain = marked.replace("+", "");
  const stem = marked.endsWith("+") ? plain + plain.at(-1) : plain;
  const ing = /[^eo]e$/.test(plain) ? `${plain.slice(0, -1)}ing` : `${stem}ing`;
  const ed = past ?? (plain.endsWith("e") ? `${plain}d` : /[^aeiou]y$/.test(plain) ? `${plain.slice(0, -1)}ied` : `${stem}ed`);
  const forms: [string, string, string] = [plain, ing, ed];
  for (const form of [ed, ing, plain]) FORMS.set(form, forms);
}

const TENSE = { plain: 0, doing: 1, did: 2 } as const;

/** A step's words with its verb, and one joined to it by "and" or "then", in `tense`; null when it doesn't start with a known one. */
function inTense(words: string, tense: keyof typeof TENSE): string | null {
  const [, first, rest] = /^(\S+)(.*)$/s.exec(words.trim()) ?? [];
  const forms = FORMS.get(first?.toLowerCase() ?? "");
  if (!forms) return null;
  const more = rest!.replace(/(,? (?:and|then|and then) )([a-z]+)(?= (?:the|a|an|its|it|each|all|every|for|to|in|on|through)\b)/g, (whole, join: string, verb: string) => {
    const also = FORMS.get(verb);
    return also ? join + also[TENSE[tense]] : whole;
  });
  return forms[TENSE[tense]] + more;
}

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** What a step with no words of its own does, by its verb. */
const PLAIN: Record<string, string> = {
  open: "open", launch: "open", navigate: "open", read: "read", snapshot: "read", text: "read", click: "click in", tap: "tap in", type: "type in", fill: "type in",
  key: "type in", press: "type in", paste: "paste in", scroll: "scroll", swipe: "swipe in", drag: "drag in", screenshot: "capture", resize: "resize", wait: "wait for",
};
const PLACE: Record<Surface, string> = { browser: "the page", computer: "the app", sim: "the app" };

/** A step in the agent's own words, in the tense its state asks: "Checking the footer links", then "Checked the footer links". */
export function stepTitle(item: ToolStep, live = false): string {
  const use = using(item)!;
  const said = item.description?.trim().replace(/\.$/, "") || `${PLAIN[use.verb] ?? "use"} ${PLACE[use.surface]}`;
  if (live) return capital(inTense(said, "doing") ?? said);
  if (item.progress === "failed") return `Couldn't ${inTense(said, "plain") ?? `finish: ${said}`}`;
  if (item.progress === "cancelled") return `Stopped ${inTense(said, "doing") ? `while ${inTense(said, "doing")}` : `at: ${said}`}`;
  return capital(inTense(said, "did") ?? said);
}

/** The site a browser step opened last. */
export function siteOf(steps: readonly ToolStep[]): string | null {
  for (const step of steps.toReversed()) {
    const found = /(?:https?:\/\/|^\s*(?:open|navigate)\s+["']?)((?:[\w-]+\.)+[a-z]{2,}(?::\d+)?|localhost(?::\d+)?|\d+(?:\.\d+){3}(?::\d+)?)/i.exec(`${using(step)?.verb} ${using(step)?.rest}`);
    if (found) return found[1]!.replace(/^www\./, "");
  }
  return null;
}

/** The app a computer step opened or read last, as the agent named it. */
export function appOf(steps: readonly ToolStep[]): string | null {
  for (const step of steps.toReversed()) {
    const use = using(step);
    const found = use && /^(?:open|read)$/.test(use.verb) && /^(?:"([^"]+)"|'([^']+)'|([A-Z][\w.-]*))/.exec(use.rest);
    if (found) return appName(found[1] ?? found[2] ?? found[3]!);
  }
  return null;
}

/** An app's name from its path: "/Applications/Calculator.app" is "Calculator". */
export const appName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop()!.replace(/\.(?:app|exe)$/i, "");

/** The device a step named last, by its name or id. */
export function deviceOf(steps: readonly ToolStep[]): string | null {
  for (const step of steps.toReversed()) {
    const found = /--device[= ]+(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(using(step)?.rest ?? "");
    if (found) return found[1] ?? found[2] ?? found[3]!;
  }
  return null;
}

/** Why a step failed, as its command said it. */
export const failureOf = (item: ToolStep) => item.output.trim().split("\n").pop()!.replace(/^error:\s*/i, "") || null;

export const LIVE_WORDS = {
  browser: "Browser",
  computer: "Computer use",
  sim: "Simulator",
  usingBrowser: (site: string | null) => (site ? `Using the browser · ${site}` : "Using the browser"),
  using: (what: string | null, surface: Surface) => `Using ${what ?? (surface === "sim" ? "a simulator" : "an app")}`,
  stopped: (what: string) => `${what} · stopped by you`,
  openTab: "Open the browser tab",
  handoffTab: "Open tab",
  tryAgain: "Try again",
  startServer: "Start the dev server, then try again.",
  inPip: "Shown in the pip",
  inPanel: "Open in the Devices panel",
  inWindow: "Open in its own window",
  showPip: "Show the pip",
  useApp: (app: string) => `Use ${app}?`,
  denied: (app: string) => `Didn't use ${app}`,
  youDenied: (app: string) => `${app} · you said no`,
  askedToUse: (app: string) => `Asked to use ${app}`,
} as const;
