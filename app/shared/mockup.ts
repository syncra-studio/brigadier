// A mockup as Rust folds it from its mockup worker [D2055, D2056]: the rounds, each with the named variants
// drawn so far, the pick, and the real screen it was built into.

/** A note at a point of one variant, as fractions of its frame's width and height. */
export type MockupNote = { id: string; variant: string; x: number; y: number; text: string };

/** The notes not sent yet: the pinned ones and the one for all variants (proposed, w13), and the round they're on, 1-based. */
export type Notes = { pins: MockupNote[]; all: string; round?: number };

/** One named variant of a round: a live fixture page and its screenshot, the fallback [D2059]. */
export type Variant = { letter: string; name: string; why?: string | null; url?: string | null; shot?: string | null };

/** A round: the variants drawn so far, whether it still draws, and the notes sent on it, which start the next. */
type Round = { variants: Variant[]; drawing: boolean; sent: MockupNote[] };

export type Mockup = {
  title: string;
  /** How many variants were asked for: 3 or 1 [D2067]. */
  count: number;
  rounds: Round[];
  /** The variant the user picked with Use, once they did. */
  picked: string | null;
  /** The round it was picked from, 1-based: Compare shows that round's fixture. */
  pickedRound?: number | null;
  /** The picked variant being wired into the app [D2068]. */
  building: boolean;
  /** The real screen it was wired into, once it is [D2069]. */
  real: string | null;
  /** The user stopped the mockup worker; notes can't reach it [D560]. */
  stopped: boolean;
  /** The step its worker said it's on (`--doing`), and the round it said it on; cleared by a send or Use. */
  doing?: { text: string; round: number } | null;
  /** When it last had news for the user (ms): a round drawn or the pick built [D560]. */
  news?: number;
  /** The notes not sent yet, kept by Rust so they survive closing the tab [D2055]. */
  draft?: Notes | null;
  /** Written by the tab-group build (a variant worker's record, no rounds): nothing here reads it [D2066]. */
  older?: boolean;
};

/** Rust's reply as a mockup: an older build's record stopped, drawn nothing, said to be from that build. */
export const mockupOf = (reply: Partial<Mockup>): Mockup =>
  Array.isArray(reply.rounds) ? (reply as Mockup) : { title: reply.title ?? "", count: 0, rounds: [], picked: null, building: false, real: null, stopped: true, older: true };

/** A live frame's page: loading, or it didn't load. Shown otherwise. */
export type Load = "loading" | "failed";

const LETTERS = ["A", "B", "C"] as const;

/** A round's variants by letter, those not drawn yet as placeholders with no name. */
export const slots = (mockup: Mockup, round: Round): Variant[] =>
  LETTERS.slice(0, mockup.count).map((letter) => round.variants.find((v) => v.letter === letter) ?? { letter, name: "" });

/** Whether a variant is drawn: it has a page or a screenshot. */
export const drawn = (variant: Variant) => Boolean(variant.url || variant.shot);

/** The mockup's busy work: a round drawing or the pick being wired in; the tab's spinner shows only then. */
export const busy = (mockup: Mockup | null) => Boolean(mockup && !mockup.stopped && (mockup.building || mockup.rounds.at(-1)?.drawing));

/** The newest round has every variant in, nothing picked yet: the user's move, Use or a note. */
export const ready = (mockup: Mockup) => {
  const last = mockup.rounds.at(-1);
  return Boolean(last && !mockup.picked && !mockup.stopped && slots(mockup, last).every(drawn));
};

/** The header's status word, from the record: Drawing B and C…, C wasn't drawn, Ready, Stopped, Building B into the app…, B built into the app, B picked · no real screen shown. */
export function statusOf(mockup: Mockup): string | null {
  const last = mockup.rounds.at(-1);
  if (mockup.older) return "From an older build";
  if (mockup.real && mockup.picked) return `${mockup.picked} built into the app`;
  if (mockup.stopped) return "Stopped";
  const missing = last && !mockup.picked ? slots(mockup, last).filter((v) => !drawn(v)).map((v) => v.letter) : [];
  // A worker's line that says it's ready while a variant is missing isn't shown.
  const doing = busy(mockup) && mockup.doing && !(missing.length && /ready|pick/i.test(mockup.doing.text)) ? `${mockup.doing.text.replace(/[.…]+$/, "")}…` : null;
  if (mockup.building && mockup.picked) return doing ?? `Building ${mockup.picked} into the app…`;
  // Its worker's turn ended with no real screen reported: built or not, the tab can't tell.
  if (mockup.picked) return `${mockup.picked} picked · no real screen shown`;
  if (ready(mockup)) return "Ready · pick one with Use, or leave a note";
  if (!last?.drawing) return last?.variants.length ? `${listed(missing)} ${missing.length > 1 ? "weren’t" : "wasn’t"} drawn` : null;
  return doing ?? `Drawing ${listed(missing)}…`;
}

/** One moment of a mockup, as its chat row tells it [D2055, D560]. */
export type MockupMoment =
  | { kind: "drawing"; count: number }
  | { kind: "ready"; round: number | null; open: boolean }
  | { kind: "waiting" }
  | { kind: "notes"; count: number; on: string[]; round: number }
  | { kind: "picked"; letter: string; /** Its worker's turn ended with no real screen reported. */ ended?: boolean }
  | { kind: "built"; letter: string }
  | { kind: "stopped" }
  | { kind: "older" };

const notes = (n: number) => (n === 1 ? "1 note" : `${n} notes`);

/** "A", "A and B", "A, B and C". */
const listed = (names: string[]) => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** "Plan card mockup", so a chat's several are told apart; "Mockup" till its title is read. */
export const mockupName = (title?: string) => (!title ? "Mockup" : /\bmockup$/i.test(title) ? title : `${title} mockup`);

/** A mockup row's two parts: its name, bright, and what's happening. */
export function mockupWords(moment: MockupMoment, name: string): [string, string] {
  switch (moment.kind) {
    case "drawing":
      return [name, moment.count === 1 ? "drawing 1 variant" : `drawing ${moment.count} variants`];
    case "ready":
      // Still the newest round, nothing picked: the user's move.
      if (!moment.open) return [name, `round ${moment.round ?? 1} ready`];
      return [moment.round ? `${name} · round ${moment.round} ready` : `${name} ready`, "pick one with Use, or leave a note"];
    case "waiting":
      // Its worker's turn ended before the round was all in.
      return [name, "waiting for your notes"];
    case "notes":
      return [`You → ${name === "Mockup" ? "mockup" : name}`, `${notes(moment.count)} on ${listed(moment.on)} · round ${moment.round} drawing`];
    case "picked":
      return [name, `you picked ${moment.letter} · ${moment.ended ? "no real screen shown" : "building for real"}`];
    case "built":
      return [name, `${moment.letter} built into the app`];
    case "stopped":
      return [name, "stopped"];
    case "older":
      return [name, "from an older build"];
  }
}
