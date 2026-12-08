// A mockup as Rust keeps it, one record from its offer on [D2055, D2056, mockup-rebuild D7]: the rounds, each
// with its named variants, the pick, the real screen it was built into, and every session that shows it.

/** The checker's viewport (main/browser/mockupCheck.ts), fitted by the canvas so responsive layouts stay whole. */
export const MOCKUP_VIEWPORT = { width: 1280, height: 800 } as const;

/** The element a note points at, as its page names it: its tag, the component and file:line where the page's
 *  framework says (a dev build), its HTML cut short, and its box as fractions of the page's width. */
export type Spot = { tag: string; component: string | null; source: string | null; html: string; box: { x: number; y: number; w: number; h: number } };

/** A note at a point of one variant, both as fractions of its frame's width; on its element where the page
 *  could be read, with a crop of it (base64 PNG till Rust keeps it as a file, then its path). */
export type MockupNote = { id: string; variant: string; x: number; y: number; text: string; spot?: Spot; crop?: string };

/** The notes not sent yet: the pinned ones and the one for all variants (proposed, w13), and the round they're on, 1-based. */
export type Notes = { pins: MockupNote[]; all: string; round?: number };

/** Where a mockup stands: Rust's one status [mockup-rebuild D7], which only Rust sets. */
export type Status =
  | { kind: "offered" }
  | { kind: "skipped" }
  | { kind: "starting" }
  | { kind: "drawing"; round: number }
  | { kind: "ready"; round: number }
  | { kind: "waitingNotes"; round: number }
  | { kind: "building"; pick: string }
  | { kind: "reviewing" }
  | { kind: "built"; real: string | null }
  | { kind: "stopped"; why: string }
  | { kind: "failed"; why: string }
  | { kind: "ended" };

/** A variant's sub-tab state: dim, a spinner, a dot, a red dot; dropped, dismissed by the user, its sub-tab gone. */
export type VariantState = "waiting" | "drawing" | "ready" | "failed" | "dropped";

/** One variant of a round, a slot from its start, named once drawn: its live fixture page and its screenshot [D2059]. */
export type Variant = {
  letter: string;
  name: string;
  why?: string | null;
  url?: string | null;
  shot?: string | null;
  state?: VariantState;
  /** Brigadier's own check of its page (M3). */
  checked?: { ok: boolean; errors: string[]; shot: string | null; at: number } | null;
  /** Its frame now, apart from the check (M3). */
  live?: { state: string; error: string | null; at: number } | null;
  dismissed?: boolean;
  /** Dismissed with its ✕, not by a pick of another: it leaves the canvas [mockup-rebuild D94, D95]. */
  closed?: boolean;
  /** The sessions whose tab had its sub-tab in front once it was ready: its dot goes there. */
  seen?: string[];
  /** Reported, Brigadier's check of it not in yet. */
  pending?: boolean;
  /** Its failed checks since it was asked for; past 2 fixes it stays failed (Rust's `FIXES`). */
  tries?: number;
  /** Failed for good: its fixes are over, as Rust says [D24]. */
  over?: boolean;
};

/** A new direction's round: one key screen each, or the whole flow in the one picked. */
export type Step = "direction" | "flow";

/** A round: its variants, the variant it was drawn from, and the notes sent on it, which start the next. */
type Round = {
  n: number;
  from?: { round: number; letter: string } | null;
  step?: Step | null;
  variants: Variant[];
  sent: MockupNote[];
  all?: string;
  asked?: boolean | null;
  /** When it started (ms); 0 from an older record. */
  at?: number;
  /** What the tab asked it with: "New colours for A", "Surprise me". */
  ask?: string | null;
};

/** A mockup's one record, as Rust keeps it in its lead's folder and pushes it with each thread that shows it [mockup-rebuild D7]. */
export type Mockup = {
  id: string;
  /** The session it was offered in. */
  lead: string;
  title: string;
  what: string;
  /** How many variants a round draws: 3 or 1 [D2067]. */
  count: number;
  /** From the app's own components (the default), or a new direction free of them. */
  kind?: "app" | "direction";
  /** The user's own words about it, verbatim, as its worker got them. */
  said?: string[];
  /** The links and image files the user gave to anchor it on. */
  refs?: string[];
  worker: string | null;
  status: Status;
  rounds: Round[];
  /** The notes not sent yet, kept by Rust so they survive closing the tab [D2055]. */
  draft?: Notes | null;
  /** The step its worker said it's on (`--doing`), and the round it said it on; cleared by a send or Use. */
  doing?: { text: string; round: number } | null;
  /** The variant the user picked with Use, and its round. */
  pick?: { round: number; letter: string; at: number; built?: boolean } | null;
  /** The real screen it was wired into, once it is [D2069]. */
  real?: string | null;
  /** The wired-in pick's review, Rust's mirror of its worker's (M6): its state, reviewer, why not, findings as triaged, and the reviewer's tab. */
  review?: Review | null;
  server?: { url: string | null; alive: boolean } | null;
  /** When it last had news for the user (ms): a round drawn or the pick built [D560]. */
  news: number;
  /** Every session that shows it, and the news it last saw there. */
  sessions: { id: string; role: "lead" | "reuse"; seen: number }[];
  cards: { id: string; kind: "offer" | "pick"; round: number | null; session: string; answered: string | null }[];
  /** Written by the tab-group build (a variant worker's record, no rounds): nothing here reads it [D2066]. */
  older?: boolean;
};

/** `state`: deciding (rule A's quick look), reviewing, fixing (its author's fix turn), done, skipped, off or unfinished (`why`). */
export type Review = {
  state: "deciding" | "reviewing" | "fixing" | "done" | "skipped" | "off" | "unfinished";
  /** The reviewer's model, as its chip names it. */
  reviewer: string | null;
  /** The reviewer's session: its browser tab is the Review sub-tab's. */
  by: string | null;
  why: string | null;
  page: { url: string | null; id: string | null; driver: "agent" | "user" } | null;
  findings: number;
  fixed: number;
  rejected: number;
  items: { text: string; fixed: boolean; why: string | null }[];
  /** While its reviewer waits on the user's answer in the chat, Rust's line saying so. */
  waits?: string | null;
};

/** Rust's reply as a mockup: an older build's record stopped, drawn nothing, said to be from that build. */
export const mockupOf = (reply: Partial<Mockup>): Mockup =>
  Array.isArray(reply.rounds)
    ? (reply as Mockup)
    : { id: "", lead: "", what: "", worker: null, title: reply.title ?? "", count: 0, rounds: [], status: { kind: "stopped", why: "" }, news: 0, sessions: [], cards: [], older: true };

/** A live frame's page: loading, or it didn't load. Shown otherwise. */
export type Load = "loading" | "failed";

/** A round's variants by letter. */
export const slots = (_mockup: Mockup, round: Round): Variant[] => round.variants;

/** Whether a variant is in: Rust's state, ready once Brigadier's check of its page passed. */
export const drawn = (variant: Variant) => variant.state === "ready";

/** Its picture: Brigadier's own, from its check, else the worker's. */
export const pictureOf = (variant: Variant) => variant.checked?.shot ?? variant.shot ?? null;

/** Failed for good: its 2 fixes are over, so the round goes on without it, with Ask again [flow 17]. */
export const over = (variant: Variant) => Boolean(variant.over);

/** Round `round` is the one its worker draws now. */
export const drawingNow = (mockup: Mockup, round: Round | undefined) => Boolean(round && round === mockup.rounds.at(-1) && (mockup.status.kind === "drawing" || mockup.status.kind === "starting"));

/** The mockup's busy work: a round drawing or the pick being wired in; the tab's spinner shows only then. */
export const busy = (mockup: Mockup | null) => Boolean(mockup && ["starting", "drawing", "building", "reviewing"].includes(mockup.status.kind));

/** The newest round has every variant in, nothing picked yet: the user's move, Use or a note. */
export const ready = (mockup: Mockup) => mockup.status.kind === "ready";

/** Round `r` (0-based) is a new direction's round: Use on it draws the whole flow in that direction, nothing built yet. */
export const isDirection = (mockup: Mockup | null | undefined, r: number) => mockup?.rounds[r]?.step === "direction";

/** Round `r` (0-based) is a flow: the direction it went with, its letter and name. */
export const wentWith = (rounds: readonly Round[], r: number) => {
  const from = rounds[r]?.step === "flow" ? rounds[r]?.from : null;
  return from ? { letter: from.letter, name: rounds[from.round - 1]?.variants.find((v) => v.letter === from.letter)?.name ?? "" } : null;
};

/** Round `r` (0-based) is a direction round the user already went on from: its flow round takes Use, never it again. */
export const wentOn = (mockup: Mockup | null | undefined, r: number) =>
  Boolean(isDirection(mockup, r) && mockup?.rounds.some((x) => x.step === "flow" && x.from?.round === r + 1));

/** A Use asked for, before the record shows it: its letter and round (1-based). */
export type Picking = { letter: string; round: number };

/** Use's pending state ends with a pick, or with the flow round that direction's Use starts. */
export const pickSettled = (mockup: Mockup | null | undefined, p: Picking | null) =>
  Boolean(!p || mockup?.pick || mockup?.rounds.some((x) => x.step === "flow" && x.from?.round === p.round && x.from.letter === p.letter));

/** The user stopped its worker; notes can't reach it [D560]. */
export const stopped = (mockup: Mockup | null) => mockup?.status.kind === "stopped";

/** The newest round, before a pick, has a variant ready that session `owner` hasn't opened: its sub-tab's dot, its tab's and
 *  its row's, as Rust's `unseen` [mockup-rebuild D7]. */
export const unseen = (mockup: Mockup | null, owner: string) =>
  Boolean(mockup && !mockup.pick && mockup.rounds.at(-1)?.variants.some((v) => v.state === "ready" && !v.seen?.includes(owner)));

/** The header's status word, from Rust's status: Starting the dev server…, Drawing B and C…, C wasn't drawn, Ready, Stopped, Building B into the app…, B built into the app, B picked · no real screen shown. */
export function statusOf(mockup: Mockup): string | null {
  const last = mockup.rounds.at(-1);
  const status = mockup.status;
  const picked = mockup.pick?.letter;
  // While a variant is missing, the record says which, not the worker's own line.
  const missing = last ? last.variants.filter((v) => !drawn(v) && !over(v) && v.state !== "dropped").map((v) => v.letter) : [];
  const now = last ? last.variants.filter((v) => v.state === "drawing").map((v) => v.letter) : [];
  if (mockup.older) return "From an older build";
  switch (status.kind) {
    case "built":
      return status.real ? `${picked} built into the app` : `${picked} picked · no real screen shown`;
    case "stopped":
      return "Stopped";
    case "building":
      return `Building ${status.pick} into the app…`;
    case "reviewing":
      // Built first, as the record says, then how its review goes: the thread's words (D74).
      return [mockup.pick?.built ? `${picked} built` : picked ? `${picked} picked` : null, mockup.review ? reviewWords(mockup.review) : "Reviewing…"].filter(Boolean).join(" · ");
    case "ready":
      return last?.step === "direction" ? "Ready · go with one, or ask for others" : "Ready · build one, or say what to change";
    case "starting":
    case "drawing":
      // Brigadier's own server, till it answers, or while it's started again [mockup-rebuild D8].
      if (mockup.server && !mockup.server.alive) return mockup.server.url ? "Restarting the dev server…" : "Starting the dev server…";
      if (last?.step === "flow" && missing.length) return `Drawing the whole flow in ${last.from?.letter ?? "the direction picked"}…`;
      // A later round redraws every variant from the notes, the worker on all at once: named as a round, not one letter.
      if (last && last.n > 1 && missing.length) return `Round ${last.n} · ${last.ask ? `${last.ask}: drawing ${listed(missing)}` : `redrawing ${listed(missing)} from your notes`}…`;
      // The one Rust says draws now, not every one still to come.
      return now.length ? `Drawing ${listed(now)}…` : missing.length ? `Drawing ${listed(missing)}…` : null;
    case "waitingNotes":
      return missing.length ? `${listed(missing)} ${missing.length > 1 ? "weren’t" : "wasn’t"} drawn` : null;
    case "failed":
      return "Its worker couldn’t start";
    case "ended":
      return "Ended";
    default:
      return null;
  }
}

/** "1 note", "3 notes". */
export const count = (n: number) => (n === 1 ? "1 note" : `${n} notes`);
/** "A", "A and B", "A, B and C". */
export const listed = (names: string[]) => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** A variant's state word, on its card and thumbnail: Ready, Drawing, Waiting, Checking, Failed, Stopped, Dismissed,
 *  Picked · built [mockup-rebuild D13, D24, D47]. `picked`: the pick, when this is its round. */
export function stateWord(v: Variant, picked: { letter: string; built: boolean } | null, stopped: boolean): string {
  if (picked) return v.letter === picked.letter ? (picked.built ? "Picked · built" : "Picked · building") : "Dismissed";
  if (v.dismissed) return "Dismissed";
  if (v.state === "failed") return "Failed";
  if (v.pending) return "Checking";
  if (v.state === "drawing") return "Drawing";
  if (drawn(v)) return "Ready";
  return stopped ? "Stopped" : "Waiting";
}

/** "Round 3 · from your 2 notes on B · 10:42", "Round 2 · the whole flow in B": where a round came from, and when it started. */
export function roundLabel(rounds: readonly Round[], at: number): string {
  const round = rounds[at]!;
  const before = rounds[at - 1];
  const notes = (before?.sent.length ?? 0) + (before?.all?.trim() ? 1 : 0);
  const on = [...new Set(before?.sent.map((pin) => pin.variant))];
  const from = at === 0 ? "first draw" : round.ask ? round.ask : round.step === "flow" && round.from ? `the whole flow in ${round.from.letter}` : round.from ? `More like ${round.from.letter}` : notes ? `from your ${count(notes)}${on.length ? ` on ${listed(on)}` : ""}` : null;
  const time = round.at ? new Date(round.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : null;
  return [`Round ${at + 1}`, round.step === "direction" ? "directions" : null, from, time].filter(Boolean).join(" · ");
}

/** A variant closed with its ✕ leaves the canvas [mockup-rebuild D94]; one dismissed before this round drew it has nothing to show here. */
export const shown = (v: Variant) => !v.closed && (v.state !== "dropped" || Boolean(pictureOf(v)));

const findings = (n: number) => (n === 1 ? "1 finding" : `${n} findings`);

/** The review's one line: Reviewing · ‹model›, its result, or why there was none. */
export function reviewWords(review: Review): string {
  const who = review.reviewer ?? "another company’s agent";
  switch (review.state) {
    case "deciding":
      return "Deciding whether it needs a review…";
    case "reviewing":
      return review.waits ?? `Reviewing · ${who}`;
    case "fixing":
      return `Reviewed by ${who}: ${findings(review.findings)} · being fixed`;
    case "done":
      return review.findings ? `Reviewed by ${who}: ${findings(review.findings)}, ${review.fixed} fixed, ${review.rejected} rejected` : `Reviewed by ${who}: no findings`;
    case "skipped":
      return `Not reviewed: ${review.why ?? "it wasn’t needed"}`;
    case "off":
      return `Review didn’t run: ${review.why ?? "no reviewer was free"}`;
    case "unfinished":
      return `Review didn’t finish: ${review.why ?? "its reviewer stopped"}`;
  }
}

export const reviewRuns = (review: Review | null | undefined) => Boolean(review && ["deciding", "reviewing", "fixing"].includes(review.state));

/** The tab's steps, each with what it does, for a new direction's mockup and for one from the app's own look [new flow]. */
export const STEPS = {
  direction: [
    { step: "direction", name: "Directions", line: "One key screen per look. Open one to see it large, or go with it." },
    { step: "flow", name: "Flow", line: "Every screen of the one you went with, in its look. Note what to change, then build it." },
    { step: "build", name: "Build", line: "Build puts it into your real screens; Try then shows the real app." },
  ],
  app: [
    { step: "variants", name: "Variants", line: "Your app’s own look, drawn a few ways. Open one to see it large, or build it." },
    { step: "build", name: "Build", line: "Build puts it into your real screens; Try then shows the real app." },
  ],
} as const;

/** The step a mockup is in: its newest round's, Build once picked. */
export function stepOf(mockup: Mockup): "variants" | Step | "build" {
  if (mockup.pick) return "build";
  return mockup.rounds.at(-1)?.step ?? "variants";
}
