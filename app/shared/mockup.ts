// A mockup as Rust keeps it (relay/mockup.rs) and pushes it on its lead's thread: one worker draws every variant, each
// a page on its one dev server, shown in one tab; the user changes one, branches new directions from one, or picks one.

/** One variant of a set: its fixture page on the mockup worker's dev server, and its picture. */
export type Variant = {
  /** "A", or "C2" for a direction drawn from C. */
  letter: string;
  name?: string | null;
  why?: string | null;
  /** Its live page, on the worker's own preview. */
  url?: string | null;
  /** Its picture, an `/attachment/…` address: what All, the card and the phone show. */
  shot?: string | null;
  /** 0 until first drawn; each Change draws the next. */
  version: number;
  /** Its newest version is in. False before its first and while a Change redraws it. */
  drawn: boolean;
  /** The user dropped it: out of the set, kept as its picture. */
  dropped?: boolean;
};

/** The variants drawn together: the first set, or the directions drawn from one variant of the set before. */
export type VariantSet = { from: string | null; variants: Variant[] };

export type Mockup = {
  /** Its one worker: it names the mockup in every op (`mockup <worker> …`). */
  worker: string;
  title: string;
  /** How many variants a set has: 3 or 1. */
  count: number;
  /** The session it was drawn for, whose branch the pick lands in. */
  lead?: string | null;
  /** Newest last: the one shown. The ones before are Earlier, kept as pictures. */
  sets: VariantSet[];
  /** The step its worker said it's on (`--doing`), while it works. */
  doing?: string | null;
  /** Its worker is in a turn: drawing, redrawing or wiring the pick in. */
  working: boolean;
  /** The user stopped its worker; a change can't reach it. */
  stopped: boolean;
  /** The variant the user picked with Use. */
  picked: string | null;
  /** The pick is being wired into the app. */
  building: boolean;
  /** The real screen it was wired into, once it is. */
  real: string | null;
  /** The review of the built pick, in a line: "Reviewed by GPT: 5 findings, 4 fixed". */
  review?: string | null;
  /** When it last had news for the user (ms): a variant drawn or the pick built. */
  news?: number;
};

/** The set shown: the newest one's variants the user hasn't dropped. */
export const shown = (mockup: Mockup): Variant[] => (mockup.sets.at(-1)?.variants ?? []).filter((v) => !v.dropped);

/** A variant by its letter, in any set: the pick may be from an earlier one. */
export const variantOf = (mockup: Mockup, letter: string | null) => mockup.sets.flatMap((s) => s.variants).find((v) => v.letter === letter);

/** Whether a variant was ever drawn: Use can take it. */
export const drawn = (variant: Variant) => variant.version > 0 && Boolean(variant.url || variant.shot);

/** The variant its worker draws now: the first of the set not in. */
export const drawing = (mockup: Mockup) => (mockup.working && !mockup.picked ? shown(mockup).find((v) => !v.drawn) : undefined);

/** Every variant of the set is in and none is picked: the user's move. */
export const ready = (mockup: Mockup) => !mockup.picked && shown(mockup).length > 0 && shown(mockup).every((v) => v.drawn);

/** "Mockup · Pull requests page": its tab's name; "Mockup" till its title is read. */
export const mockupName = (title?: string | null) => (title ? `Mockup · ${title}` : "Mockup");

/** "A · Dense list", or "A" till it's named. */
export const variantName = (variant: Variant) => (variant.name ? `${variant.letter} · ${variant.name}` : variant.letter);

/** "A", "A and B", "A, B and C". */
const listed = (names: string[]) => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/**
 * Where a mockup stands, in the one line its card and its tab both say: "starting its dev server", "A is in · drawing
 * B", "3 variants ready", "3 directions from C · drawing C2", "building C2 into the app", "C2 is built into the app".
 */
export function statusOf(mockup: Mockup): string {
  const doing = mockup.working && mockup.doing ? mockup.doing.charAt(0).toLowerCase() + mockup.doing.slice(1).replace(/[.…]+$/, "") : null;
  if (mockup.picked) return mockup.building ? (doing ?? `building ${mockup.picked} into the app`) : `${mockup.picked} is built into the app`;
  const set = shown(mockup);
  const from = mockup.sets.at(-1)?.from;
  const next = set.find((v) => !v.drawn);
  if (!next) return set.length === 1 ? `${set[0]?.letter ?? "A"} is ready` : `${set.length} ${from ? `directions from ${from}` : "variants"} ready`;
  const done = set.filter((v) => v.drawn).map((v) => v.letter);
  if (mockup.stopped) return done.length ? `stopped · ${listed(done)} drawn` : "stopped";
  if (!mockup.working) return done.length ? `${done.length} of ${set.length} drawn` : "nothing drawn yet";
  const now = doing ?? `${next.version > 0 ? "redrawing" : "drawing"} ${next.letter}`;
  const lead = from ? `${set.length} directions from ${from}` : done.length ? `${listed(done)} ${done.length === 1 ? "is" : "are"} in` : null;
  return lead ? `${lead} · ${now}` : now;
}
