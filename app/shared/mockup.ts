// A mockup as Rust folds it from its variants' workers (`mockup <wid>`, relay/mockup/tab.rs) [D2055, D2056]: one
// worker per variant, each drawing in its own tab of the mockup's tab group, the pick, and the real screen it was built into.

/** One variant, drawn by its own worker: its live fixture page and its screenshot, the phone's [D2059]. */
export type Variant = {
  worker: string;
  letter: string;
  name?: string | null;
  why?: string | null;
  url?: string | null;
  shot?: string | null;
  /** The round it draws or last drew, 1-based: a note on it starts the next. */
  round: number;
  /** Its newest round is drawn: the user's move. */
  drawn: boolean;
  drawing: boolean;
  /** The step its worker said it's on (`--doing`), while it works. */
  doing?: string | null;
  /** The user stopped its worker; notes can't reach it [D560]. */
  stopped: boolean;
};

export type Mockup = {
  title: string;
  /** How many variants were asked for: 3 or 1 [D2067]. */
  count: number;
  /** Its first variant's worker: it names the tab group. */
  group: string;
  /** The session it was drawn for, whose branch the pick lands in. */
  lead?: string | null;
  variants: Variant[];
  /** The variant the user picked with Use, once they did. */
  picked: string | null;
  /** The picked variant being wired into the app [D2068]. */
  building: boolean;
  /** The real screen it was wired into, once it is [D2069]. */
  real: string | null;
  /** When it last had news for the user (ms): a variant drawn or the pick built [D560]. */
  news?: number;
};

/** Whether a variant was ever drawn: it has a name and a page or a screenshot, so Use can take it. */
export const drawn = (variant: Variant) => Boolean(variant.name && (variant.url || variant.shot));

/** The mockup's busy work: a variant drawing or the pick being wired in; the row's spinner shows only then. */
export const busy = (mockup: Mockup | null) => Boolean(mockup && (mockup.building || mockup.variants.some((v) => v.drawing && !v.stopped)));

/** Every variant's newest round is drawn, nothing picked yet: the user's move, Use or a note. */
export const ready = (mockup: Mockup) => !mockup.picked && mockup.variants.length > 0 && mockup.variants.every((v) => v.drawn);

/** Every variant's worker was stopped. */
export const stopped = (mockup: Mockup) => mockup.variants.length > 0 && mockup.variants.every((v) => v.stopped);

/** A variant's tab's name: "A · Dense list", or "Variant A" till it's named. */
export const variantName = (variant: Variant) => (variant.name ? `${variant.letter} · ${variant.name}` : `Variant ${variant.letter}`);

/** A variant's bar's status: its step, Drawing A…, Ready…, Stopped, Building B into the app…, B built into the app. */
export function statusOf(mockup: Mockup, variant: Variant): string {
  const { picked } = mockup;
  const { letter } = variant;
  const doing = variant.doing ? `${variant.doing.replace(/[.…]+$/, "")}…` : null;
  if (picked && picked !== letter) return `${picked} is picked`;
  if (picked && mockup.real) return `${picked} built into the app`;
  if (picked) return mockup.building ? (doing ?? `Building ${picked} into the app…`) : `${picked} built into the app`;
  if (variant.stopped) return drawn(variant) ? "Stopped · Use has the lead build it" : "Stopped";
  if (variant.drawing) return doing ?? (variant.round > 1 ? `Redrawing ${letter}…` : `Drawing ${letter}…`);
  if (variant.drawn) return "Ready · use it, or leave a note";
  // Its worker's turn ended before it drew.
  return "Waiting for your note";
}
