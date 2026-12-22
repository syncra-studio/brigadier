// What each job does now, in the page's words, read from Rust's table: it ranks and picks, never this page.
import { CODE_ID, type Entry, IMAGES_ID, type Job, type NowEntry, REVIEW_ID, type Routing, type Rule } from "../../../shared/routing";
import { named } from "../components/composer/model-keys";
import type { ModelGroup } from "../components/composer/model-picker";

export type ModelRef = Pick<Entry, "agent" | "model">;
export const keyOf = (entry: ModelRef) => `${entry.agent}/${entry.model}`;
export const nameOf = (groups: ModelGroup[], entry: ModelRef) => named(groups, entry.agent, entry.model);
export const markOf = (groups: ModelGroup[], entry: ModelRef | null) => groups.find((group) => group.provider === entry?.agent)?.mark ?? null;
export const agentName = (groups: ModelGroup[], agent: string) => {
  const group = groups.find((each) => each.provider === agent);
  return group?.short ?? group?.label ?? agent;
};
const modelOf = (groups: ModelGroup[], entry: ModelRef) =>
  groups.find((group) => group.provider === entry.agent && !group.unavailable)?.models.find((model) => model.id === entry.model);

export const barred = (rules: readonly Rule[], entry: ModelRef) => rules.some((rule) => rule.never === "model" && keyOf(rule) === keyOf(entry));
/** Whether a model can't be picked any more: its agent is off or lists it no more, or a rule bars it. */
export const isGone = (groups: ModelGroup[], rules: readonly Rule[], entry: ModelRef) => !modelOf(groups, entry) || barred(rules, entry);

/** Why an entry can't run now; Rust says "Full until 15:10" of one whose accounts are used up. */
export const offWords = (state: NowEntry) => (state.full ? (state.text ?? "Out").replace(/^Full/, "Out") : (state.text ?? "Can't run now"));
/** "until 15:10", or "for now" where nobody says when. */
const untilOf = (state: NowEntry | undefined) => /until .+$/.exec(state?.text ?? "")?.[0] ?? "for now";

export type Shown = {
  /** The user's own order is in use here. */
  yours: boolean;
  /** Review, switched off. */
  off: boolean;
  entries: Entry[];
  states: Readonly<Record<string, NowEntry>>;
  /** What it would use now; none when nothing here can run, or while `choosing`: Brigadier is asked and hasn't said. */
  now: ModelRef | null;
  choosing: boolean;
  /** `now` stands in for this one, whose accounts are used up `until` then. */
  standsInFor: ModelRef | null;
  until: string;
  /** Why nothing can run. */
  stuck: string | null;
};
export type Row = { job: Job; shown: Shown };

const isYours = (table: Routing, job: Job) => table.picks === "me" && job.mode === "yours";
/** What a job tries: the user's order whole, or Brigadier's. */
const orderOf = (table: Routing, job: Job) => (isYours(table, job) && job.own) || job.entries;
const sameOrder = (a: Entry[], b: Entry[]) => a.length === b.length && a.every((entry, index) => keyOf(entry) === keyOf(b[index]!));

/** Each job as `table` has it. `settled`: the last table Rust gave, which `table` may be ahead of while a change saves. */
export function rowsOf(table: Routing, settled: Routing, groups: ModelGroup[]): Row[] {
  const show = (job: Job, coder: ModelRef | null): Shown => {
    const yours = isYours(table, job);
    const entries = orderOf(table, job);
    const was = settled.jobs.find((each) => each.id === job.id);
    // By its name there: `now` is keyed by name, and this change may be renaming it.
    const said = was && settled.now?.[was.name];
    const states = said?.entries ?? {};
    const isReview = job.id === REVIEW_ID;
    const off = isReview && !table.review;
    const fits = entries.filter((entry) => !isReview || entry.agent !== coder?.agent);
    const settledOrder = was !== undefined && sameOrder(orderOf(settled, was), entries);
    const now = settledOrder ? (said?.active ?? null) : (fits.find((entry) => !states[keyOf(entry)]?.off) ?? null);
    const choosing = !now && !yours && !entries.length && table !== settled;
    const before = now ? fits.slice(0, Math.max(0, fits.findIndex((entry) => keyOf(entry) === keyOf(now)))) : fits;
    const full = before.find((entry) => states[keyOf(entry)]?.full) ?? null;
    const until = untilOf(full ? states[keyOf(full)] : undefined);
    const stuck = (): string => {
      if (!entries.length) {
        if (yours) return "This job has no model yet.";
        // Brigadier found none: every one there is is barred, or none can do it.
        const could = groups.flatMap((group) => (group.unavailable ? [] : group.models.filter((model) => job.id !== IMAGES_ID || model.draws).map((model) => ({ agent: group.provider, model: model.id }))));
        if (job.id === IMAGES_ID && !could.length) return "None of your agents makes images.";
        return could.every((entry) => barred(table.rules, entry)) ? "Your rules leave out every model it could use." : "None of your models can do this job now.";
      }
      if (full) return `${nameOf(groups, full)} is out ${until}, and ${fits.length > 1 ? "no other model here can run." : "this job has no other model."}`;
      if (coder && entries.some((entry) => !states[keyOf(entry)]?.off)) return `Review needs a model from another company than ${nameOf(groups, coder)}.`;
      if (entries.every((entry) => barred(table.rules, entry))) return "Your rules leave out every model here.";
      return "No model here can run now.";
    };
    return { yours, off, entries, states, now, choosing, standsInFor: now && full, until, stuck: now || choosing ? null : stuck() };
  };
  const code = table.jobs.find((job) => job.id === CODE_ID);
  const coder = code ? show(code, null).now : null;
  return table.jobs.map((job) => ({ job, shown: show(job, coder) }));
}

/** The agents used up that some job would use now, in words: a whole agent, or the one model of it that is. */
export function outOf(rows: Row[], groups: ModelGroup[]): string[] {
  const lines = new Map<string, string>();
  for (const { shown } of rows) {
    if (shown.off) continue;
    const full = shown.standsInFor ?? (shown.stuck && shown.entries.find((entry) => shown.states[keyOf(entry)]?.full));
    if (!full) continue;
    const some = rows.some((row) => row.shown.entries.some((entry) => entry.agent === full.agent && !row.shown.states[keyOf(entry)]?.off));
    const key = some ? keyOf(full) : full.agent;
    const line = `${some ? nameOf(groups, full) : agentName(groups, full.agent)} is out ${untilOf(shown.states[keyOf(full)])}.`;
    // Only where a next one is there to do it; a stuck job says so itself.
    if (shown.standsInFor) lines.set(key, `${line} The next best one does its jobs${line.endsWith("for now.") ? "" : " until then"}.`);
    else if (!lines.has(key)) lines.set(key, line);
  }
  return [...lines.values()];
}

const list = (words: string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);
/** Why a model does these jobs, in a few words; without scores on it, none are claimed. */
export function because(rows: Row[], coder?: string): string {
  const best = rows.filter(({ job, shown }) => !(job.kept && shown.now && job.entries[0] && keyOf(shown.now) === keyOf(job.entries[0])));
  if (!best.length) return "You switched back to it";
  const scored = best.filter(({ shown }) => shown.now && shown.states[keyOf(shown.now)]?.points != null).map((row) => row.job);
  const on = [...new Set(scored.flatMap((job) => (job.id !== REVIEW_ID && job.on) || []))];
  if (on.length) return `Best at ${list(on)}`;
  const review = best.some((row) => row.job.id === REVIEW_ID);
  if (!scored.length) return review && coder && coder !== best[0]!.shown.now?.agent ? "From another company" : "No scores yet";
  if (review) return coder && coder !== best[0]!.shown.now?.agent ? "Best from another company" : "Best second opinion";
  return scored.some((job) => job.id === "quick") ? "Best of the fast ones" : "Best overall";
}

/** The models an order may pick from: without the ones a rule bars (unless they're in it) and the efforts above a rule's. */
export function pickable(job: Job, entries: Entry[], rules: Rule[], groups: ModelGroup[], efforts: boolean): ModelGroup[] {
  const images = job.id === IMAGES_ID;
  const listed = new Set(entries.map(keyOf));
  return groups
    .map((group) => {
      const caps = rules.flatMap((rule) => (rule.never === "above" && (rule.agent === null || rule.agent === group.provider) ? [rule.effort] : []));
      return {
        ...group,
        models: group.models
          .filter((model) => listed.has(`${group.provider}/${model.id}`) || (!barred(rules, { agent: group.provider, model: model.id }) && (!images || model.draws)))
          // A model lists its efforts from the lowest up.
          .map((model) => ({ ...model, efforts: efforts ? caps.reduce((left, cap) => (left.includes(cap) ? left.slice(0, left.indexOf(cap) + 1) : left), model.efforts) : [] })),
      };
    })
    .filter((group) => group.models.length > 0 || (group.unavailable && !images));
}
