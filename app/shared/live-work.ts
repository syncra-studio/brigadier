// Work in the browser, an app or a simulator, which a turn's one card shows (Rust says which steps those are): the steps
// it shows and their words. Drawing is each app's own.
import type { Item } from "./thread";

export type ToolStep = Extract<Item, { kind: "tool" }>;
export type Surface = NonNullable<ToolStep["uses"]>["surface"];

/** What a turn's card shows: its steps on screen, in order, a skill's own too; `now`: the turn's newest step is one of them. */
export type Used = { steps: ToolStep[]; now: boolean };

/** The card at `at`'s steps, in the turn starting at `from`: up to the next card, where a turn carried on has its own. */
export function usedBy(items: readonly Item[], from: number, at: number): Used {
  let steps: ToolStep[] = [];
  let now = false;
  for (let i = from; i < items.length && items[i]!.turnId === items[at]!.turnId; i++) {
    const item = items[i]!;
    if (item.kind === "live" && i > at) break;
    if (item.kind === "live" && i < at) steps = [];
    if (item.hidden || item.kind === "live" || item.kind === "group" || item.kind === "reasoning") continue;
    const own = item.kind === "tool" ? [item, ...(item.log ?? [])].filter((step): step is ToolStep => step.kind === "tool" && Boolean(step.uses)) : [];
    steps.push(...own);
    now = own.length > 0;
  }
  return { steps, now };
}

// A verb's forms as [plain, -ing, -ed]. A doubled last letter is marked with +, an irregular past follows its slash.
const VERBS =
  "add adjust allow apply ask book/booked browse build/built capture change check choose/chose clear click close collect compare complete confirm connect copy count create delete download drag+ edit empty enter exercise expand explore fetch fill find/found finish fit+ fix follow get+/got go/went grab+ handle hide/hid hover import inspect install interact keep/kept launch list load locate log+ look make/made measure move navigate open paste pause play pick picture press preview publish read/read record refresh reload remove rename reopen reproduce rerun+/reran reset+/reset resize restart retry return review rotate run+/ran save scan+ screenshot scroll search see/saw select send/sent set+/set show/showed sign shut+/shut sort start stop+ submit swipe switch take/took tap+ test toggle tour trigger try turn type update upload use verify view visit wait walk watch write/wrote zoom";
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
export function stepTitle(item: Pick<ToolStep, "uses" | "description" | "progress">, live = false): string {
  const use = item.uses!;
  const does = PLAIN[use.verb] ?? "use";
  const named = use.surface === "computer" ? appOf([item]) : use.surface === "browser" && does === "open" ? siteOf([item]) : null;
  const said = item.description?.trim().replace(/\.$/, "") || `${does} ${named ?? PLACE[use.surface]}`;
  if (live) return capital(inTense(said, "doing") ?? said);
  if (item.progress === "failed") return `Couldn't ${inTense(said, "plain") ?? `finish: ${said}`}`;
  if (item.progress === "cancelled") return `Stopped ${inTense(said, "doing") ? `while ${inTense(said, "doing")}` : `at: ${said}`}`;
  return capital(inTense(said, "did") ?? said);
}

/** The site a browser step opened last. */
export function siteOf(steps: readonly Pick<ToolStep, "uses">[]): string | null {
  for (const step of steps.toReversed()) {
    const found = /(?:https?:\/\/|^\s*(?:open|navigate)\s+["']?)((?:[\w-]+\.)+[a-z]{2,}(?::\d+)?|localhost(?::\d+)?|\d+(?:\.\d+){3}(?::\d+)?)/i.exec(`${step.uses?.verb} ${step.uses?.rest}`);
    if (found) return found[1]!.replace(/^www\./, "");
  }
  return null;
}

/** The app a computer step opened or read last, as the agent named it. */
export function appOf(steps: readonly Pick<ToolStep, "uses">[]): string | null {
  for (const step of steps.toReversed()) {
    const use = step.uses;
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
    const found = /--device[= ]+(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(step.uses?.rest ?? "");
    if (found) return found[1] ?? found[2] ?? found[3]!;
  }
  return null;
}

/** What a turn's work on screen used, each once: "Browser · Calculator". `device`: the simulator's name, where it's known. */
export function usedNames(steps: readonly ToolStep[], device?: string | null): string {
  const on = (surface: Surface) => steps.filter((step) => step.uses!.surface === surface);
  const names = steps.map(({ uses }) => (uses!.surface === "browser" ? LIVE_WORDS.browser : uses!.surface === "computer" ? (appOf(on("computer")) ?? LIVE_WORDS.computer) : (device ?? deviceOf(on("sim")) ?? LIVE_WORDS.sim)));
  return [...new Set(names)].join(" · ");
}

export const LIVE_WORDS = {
  browser: "Browser",
  computer: "Computer use",
  sim: "Simulator",
  usingBrowser: (site: string | null) => (site ? `Using the browser · ${site}` : "Using the browser"),
  using: (what: string | null, surface: Surface) => `Using ${what ?? (surface === "sim" ? "a simulator" : "an app")}`,
  stopped: (what: string) => `${what} · stopped by you`,
  openTab: "Open the browser tab",
  handoffTab: "Open tab",
  inPip: "Shown in the pip",
  inPanel: "Open in the Devices panel",
  inWindow: "Open in its own window",
  showPip: "Show the pip",
  useApp: (app: string) => `Use ${app}?`,
  denied: (app: string) => `Didn't use ${app}`,
  youDenied: (app: string) => `${app} · you said no`,
  askedToUse: (app: string) => `Asked to use ${app}`,
} as const;
