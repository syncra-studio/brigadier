import { accountId, type SwitchAgent } from "../accounts";
import type { Row } from "../rows";
import { store } from "../store";
import type { Runner } from "./run";

// Model and effort choice, for both apps [D58]: the lists Rust sends, what a session runs on and the command a pick sends.

/** A model an agent offers, and the effort levels it takes ("low", "xhigh"…). PROPOSED. */
export type Model = {
  id: string;
  name: string;
  efforts: string[];
  defaultEffort?: string;
  /** Being retired, as its CLI's list says: when (ms) and the model it suggests instead, each null where not said. */
  retiring?: { at: number | null; to: string | null } | null;
  /** Whether it takes images, where its CLI says; unknown counts as yes [D2022 #14]. */
  images?: boolean | null;
  /** Whether it runs at the Auto level; unknown counts as yes. */
  auto?: boolean | null;
  /** Whether it makes and edits images with a tool of its own, where its CLI says [D298]. */
  draws?: boolean | null;
  /** What its fast tier offers, where it has one: the Fast switch's tip. */
  fast?: string | null;
  /** An older model its CLI still offers beside a newer one: it waits under Older models. */
  legacy?: boolean;
  /** The CLI's default model when unpicked. */
  default?: boolean;
};

/**
 * An agent's models, under its name and mark (one SVG from its adapter, as onboarding draws it). `unavailable`: its CLI
 * isn't installed ("install") or isn't signed in ("sign-in"), so it has no models to show yet. PROPOSED.
 */
export type ModelGroup = {
  provider: string;
  label: string;
  /** The short name it goes by ("Claude" for "Claude Code"). */
  short?: string | null;
  mark: string | null;
  models: Model[];
  unavailable?: "install" | "sign-in" | null;
  account?: string | null;
  error?: string | null;
  loading?: boolean;
  /** Each signed-in account's limits, where Rust serves them [D337]. */
  usage?: Quota[] | null;
};

/** What the session runs on; `fast` on its model's fast tier. */
export type ModelChoice = { provider: string; model: string; effort: string | null; fast?: boolean };

/** The model and effort a new chat starts on, the last picked, as Rust keeps them: by project id, "" for chats in none. */
export type ModelPick = { provider: string; model: string; effort: string | null; fast?: boolean };
export type ModelPicks = Record<string, ModelPick>;
/** `a` is still `b`: the same model, effort and Fast, as a pick clicked here is while Rust keeps it. */
export const samePick = (a: ModelPick | null | undefined, b: ModelPick | null | undefined): boolean =>
  Boolean(a && b && a.provider === b.provider && a.model === b.model && a.effort === b.effort && Boolean(a.fast) === Boolean(b.fast));
/** The command keeping `pick` as where a new chat in `project` (none: no project) starts. */
export const pickArgs = (project: string | null | undefined, pick: ModelPick): string[] =>
  ["pick", ...(project ? ["--project", project] : []), "--agent", pick.provider, "--model", pick.model, ...(pick.effort ? ["--effort", pick.effort] : []), ...(pick.fast ? ["--fast"] : [])];

const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
const rank = (effort: string) => EFFORTS.indexOf(effort.toLowerCase());
/**
 * The effort of `model`'s nearest `wanted`, as Rust's `map_effort`: the same level, else the nearest on the scale (`max`
 * its highest, `low` its lowest but none); its own default where none is wanted or the level is unknown; null where it has none.
 */
export function fitEffort(wanted: string | null | undefined, model: Pick<Model, "efforts" | "defaultEffort">): string | null {
  const { efforts } = model;
  if (!efforts.length) return null;
  const own = model.defaultEffort && efforts.includes(model.defaultEffort) ? model.defaultEffort : efforts[0]!;
  const want = wanted?.toLowerCase();
  if (!want) return own;
  const exact = efforts.find((each) => each.toLowerCase() === want);
  if (exact) return exact;
  if (want === "max") return efforts.at(-1)!;
  if (want === "none" || want === "minimal") return efforts[0]!;
  if (want === "low") return efforts.find((each) => each.toLowerCase() !== "none") ?? efforts[0]!;
  const target = rank(want);
  if (target < 0) return own;
  // Nearest, never "none" while another is there, and the higher of two as near.
  const ranked = efforts.filter((each) => rank(each) >= 0).map((each) => ({ each, by: [Number(rank(each) === 0 && efforts.length > 1), Math.abs(rank(each) - target), Number(rank(each) < target)] }));
  ranked.sort((a, b) => a.by[0]! - b.by[0]! || a.by[1]! - b.by[1]! || a.by[2]! - b.by[2]!);
  return ranked[0]?.each ?? (want === "high" || want === "xhigh" ? efforts.at(-1)! : efforts[Math.floor(efforts.length / 2)]!);
}

/** The effort a picked model takes: the one clicked, else the one in use for the model in use; any other model, of any agent, the nearest it has.
 * `used`: the model in use, whose own default an effort never picked stands for. */
export const effortOf = (model: Model, _provider: string, value: ModelChoice, inUse: boolean, clicked?: string, used?: Model): string | null =>
  clicked ?? (inUse ? value.effort : fitEffort(value.effort ?? (used ? fitEffort(null, used) : null), model));

/** An older model, under Older models: unless it's the one in use or starred. */
export const isOld = (model: Model, inUse: boolean, starred: boolean): boolean => model.legacy === true && !inUse && !starred;

const FAVORITES = "favorite-models";
/** The starred models, "agent/model", kept across launches; the phone's localStorage (state.ts's) may not be there yet, and is empty then. */
export const favorites = store<readonly string[]>(JSON.parse(globalThis.localStorage?.getItem(FAVORITES) ?? "[]"));
/** Stars a model, or takes its star away. */
export function star(key: string): void {
  const now = favorites.get();
  favorites.set(now.includes(key) ? now.filter((each) => each !== key) : [...now, key]);
  localStorage.setItem(FAVORITES, JSON.stringify(favorites.get()));
}

/** One signed-in account's limits as Rust serves them on a model group (C1): `used` and `resets` null where unknown. */
export type Quota = { account: string; name: string; limits: { name: string; used: number | null; resets: number | null }[] };

/** A session's row with what its next turn runs on, from Rust's fold [D129]; `picked` is another agent the next message goes to. */
export type ModelRow = Row & {
  model?: string | null;
  effort?: string | null;
  /** On its model's fast tier. */
  fast?: boolean;
  /** `now`: picked while a turn ran, so it takes over as that turn ends [D98]. */
  picked?: { backend: string; model: string; effort: string | null; fast?: boolean; now?: boolean; account?: string | null; to_label?: string } | null;
  running?: boolean;
  /** The last `set` Rust took, by the app's op id [D30]. */
  setup_op?: string | null;
};

type Rust = {
  provider: string;
  label: string;
  short: string | null;
  mark: string | null;
  unavailable: "install" | "sign-in" | null;
  models: {
    id: string;
    name: string;
    efforts: string[];
    default_effort: string | null;
    fast: string | null;
    legacy: boolean;
    draws?: boolean | null;
    images?: boolean | null;
    local?: boolean;
    default?: boolean;
  }[];
  usage?: Quota[] | null;
};

/** Rust's groups in the kit picker's shape. */
export const asGroups = (groups: Rust[]): ModelGroup[] =>
  groups.map((group) => ({ ...group, models: group.models.map(({ default_effort, ...model }) => ({ ...model, defaultEffort: default_effort ?? undefined })) }));

/** One Mac's last model list, which names a session's model before its own list comes [D58]. */
/** A chat's own list: its agent's models on its login, which another login's may not match. */
/** A login picked for the next turn has its own list [D226]. */
export const modelScope = (id: string, row?: { backend?: string; account?: string | null; picked?: { backend: string; account?: string | null } | null }) =>
  JSON.stringify([id, row?.backend, row?.account, row?.picked?.backend, row?.picked?.account]);

export function modelState() {
  let lastGroups: ModelGroup[] | null = null;
  const own = new Map<string, ModelGroup[]>();
  /** A chat's own list once read (`modelScope`), else the last list read. */
  const of = (scope?: string) => (scope ? own.get(scope) : undefined) ?? lastGroups;
  /** Whether a session's model takes images, by its own list; unknown counts as yes [D2022 #14]. */
  const takesImages = (provider?: string, model?: string | null, scope?: string) =>
    of(scope)?.find((group) => group.provider === provider)?.models.find((each) => each.id === model)?.images !== false;

  /** The levels a model runs at, by `groups` (else the last list read): no Auto where its CLI says it has none. */
  const levelsOf = <Level extends string>(levels: readonly Level[], provider?: string, model?: string | null, groups = lastGroups) => {
    const listed = groups?.find((group) => group.provider === provider)?.models.find((each) => each.id === model);
    return listed?.auto === false ? levels.filter((level) => level !== "auto") : levels;
  };
  const keep = (groups: ModelGroup[], scope?: string) => {
    if (scope) own.set(scope, groups);
    lastGroups = groups;
  };
  return { takesImages, levelsOf, keep, last: () => lastGroups, of };
}

/** What the session runs on: the agent picked for its next message, else its own model; null before Rust names one. */
export const choiceOf = (row: ModelRow | undefined): ModelChoice | null =>
  row?.picked
    ? { provider: row.picked.backend, model: row.picked.model, effort: row.picked.effort, fast: row.picked.fast === true }
    : row?.model
      ? { provider: row.backend, model: row.model, effort: row.effort ?? null, fast: row.fast === true }
      : null;

/**
 * The command a pick sends, under its op id; `account`, a login of the chat's agent ("" the computer's) [D226], and
 * `look`, only what that login's connections change, nothing set [D225].
 */
export function setArgs(id: string, choice: ModelChoice, op: string, account?: string | null, look = false): string[] {
  const args = ["set", id, "--agent", choice.provider, "--model", choice.model, "--op", op];
  if (choice.effort) args.push("--effort", choice.effort);
  if (choice.fast) args.push("--fast");
  if (account != null) args.push("--account", account);
  if (look) args.push("--look");
  return args;
}

/** The session's model, by name, and what its CLI says of its retiring (D487). */
export type Retiring = { name: string; at: number | null; to: string | null };
/** What the list says of the model `choice` runs, another of its models naming the suggested one; none when it says nothing. */
export function retiringOf(groups: readonly ModelGroup[] | null | undefined, choice: ModelChoice | null): Retiring | undefined {
  const models = groups?.find((group) => group.provider === choice?.provider)?.models;
  const current = models?.find((model) => model.id === choice?.model);
  if (!current?.retiring) return undefined;
  const to = current.retiring.to;
  return { name: current.name, at: current.retiring.at, to: models?.find((model) => model.id === to)?.name ?? to };
}
/** "A retires on 12 Dec." with what it suggests, never a move it hasn't said it makes [D74]. */
export function retiringWords({ name, at, to }: Retiring): string {
  const when = at === null ? `${name} is being retired.` : at > Date.now() ? `${name} retires on ${new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}.` : `${name} was retired.`;
  return to ? `${when} ${to} is suggested instead.` : `${when} Pick another model to keep going.`;
}

/** The login a chat's next message goes on, by id ("" the computer's, or its merged `own_login` row in `agent`): one picked, else its own [D226]. */
export const loginOf = (row: ModelRow | undefined, agent?: SwitchAgent): string =>
  accountId(agent, row?.picked?.backend === row?.backend && row?.picked?.account != null ? row.picked.account : (row?.account ?? ""));

/** A pick's pending line, named as the picker names them: another agent or login as a switch; its own agent picked back cancels that pick, a model line only for another model; none when nothing changes [D76]. */
export function pickLine(groups: ModelGroup[] | null, row: ModelRow | undefined, choice: ModelChoice, op: string): { op: string; from: string | null; to: string; agent?: string; backend?: string; effort?: string | null } | null {
  const shown = choiceOf(row);
  const group = (provider?: string) => groups?.find((each) => each.provider === provider);
  const name = (provider?: string, model?: string | null) => group(provider)?.models.find((each) => each.id === model)?.name ?? model ?? null;
  const to = name(choice.provider, choice.model) ?? choice.model;
  const agent = choice.provider !== row?.backend || (row?.picked?.backend === row?.backend && row?.picked?.account != null) ? (group(choice.provider)?.label ?? choice.provider) : undefined;
  // The model its agent runs: one picked there, else its own, never another agent's picked one.
  const was = row?.picked?.backend === choice.provider ? row.picked.model : row?.model;
  return agent || choice.model !== was ? { op, from: agent ? (group(shown?.provider)?.label ?? null) : name(choice.provider, was), to, agent, backend: choice.provider, effort: choice.effort } : null;
}

/**
 * A session's model list: Rust's cached one fills an empty picker only, never replacing a list shown; the fresh one
 * replaces it (`fresh`, then `refreshed`); `failed` only for the fresh one.
 */
export function loadModels(run: Runner, id: string, on: { list: (groups: ModelGroup[], fresh: boolean) => void; refreshed?: () => void; failed: (cause: unknown) => void }): void {
  run(["models", "--session", id, "--older"]).then((reply) => on.list(asGroups(reply.groups), false), () => {});
  run(["models", "--session", id, "--older", "--fresh"]).then((reply) => {
    on.list(asGroups(reply.groups), true);
    on.refreshed?.();
  }, on.failed);
}

/**
 * A project's newest chat of the user's own (or Chats' when null, any project's when omitted): never a worker, a note's
 * chat, a schedule's run or setup, or one archived. What a new chat started on before Rust kept its pick [D129].
 */
export const latestOf = <T extends Pick<Row, "project" | "sent"> & Partial<Pick<Row, "worker" | "noteChat" | "schedule" | "scheduling" | "archived">>>(rows: readonly T[], project?: string | null): T | undefined => {
  const own = rows.filter((row) => !row.worker && !row.noteChat && !row.schedule && !row.scheduling && !row.archived);
  const match = own.filter((row) => (project === undefined ? row.project : (row.project ?? null) === project));
  return [...match].sort((a, b) => b.sent - a.sent)[0];
};

/**
 * `choice` by the id its agent lists it under now: as it is, else the model listed by the name it had (`names`, by
 * "agent/id"), as two logins of one agent can list one model under two ids. The same object where nothing changes.
 */
export function listedAs<T extends ModelChoice | null | undefined>(choice: T, groups: readonly ModelGroup[] | null | undefined, names?: ReadonlyMap<string, string>): T {
  const models = choice ? groups?.find((group) => group.provider === choice.provider)?.models : undefined;
  if (!choice || !models || models.some((each) => each.id === choice.model)) return choice;
  const name = names?.get(`${choice.provider}/${choice.model}`);
  const same = name ? models.find((each) => each.name === name) : undefined;
  return same ? { ...choice, model: same.id } : choice;
}

/**
 * A new chat's model: the one picked (the project's own, else the last picked there, Rust's), else `last`'s (never its
 * Fast), else the first an agent offers, one on this computer first, at the nearest effort to the one wanted. Only a fresh
 * list can disprove a pick; cache may offer the first one, never replace it [D129]. `names` finds a pick or `last`'s
 * model under the id another login lists it by.
 */
export function startModel(picked: ModelChoice | null | undefined, last: Pick<ModelRow, "backend" | "model" | "effort" | "picked"> | undefined, groups: readonly ModelGroup[] | null | undefined, fresh: boolean, names?: ReadonlyMap<string, string>, available?: (provider: string, model?: string | null) => boolean): ModelChoice | null {
  const has = (choice: ModelChoice | null | undefined): choice is ModelChoice =>
    Boolean(choice && groups?.some((group) => !group.unavailable && group.provider === choice.provider && group.models.some((each) => each.id === choice.model)));
  const lastUsed = last ? choiceOf(last as ModelRow) : null;
  const lastChoice = listedAs(lastUsed ? { provider: lastUsed.provider, model: lastUsed.model, effort: lastUsed.effort } : null, groups, names);
  picked = listedAs(picked, groups, names);
  // Older models last, so none is a new chat's first while a newer one is listed.
  const offered = groups?.filter((group) => !group.unavailable).flatMap((group) => group.models.map((each) => ({ group, each }))).sort((a, b) => Number(a.each.legacy ?? false) - Number(b.each.legacy ?? false));
  const wanted = picked?.effort ?? lastChoice?.effort;
  const pickFirst = (list: typeof offered) => {
    const first = list?.find(({ each }) => (each as { local?: boolean }).local && !each.legacy) ?? list?.[0];
    return first ? { provider: first.group.provider, model: first.each.id, effort: fitEffort(wanted, first.each) } : null;
  };
  const healthy = available ? offered?.filter(({ group, each }) => available(group.provider, each.id)) : offered;
  const firstChoice = pickFirst(healthy?.length ? healthy : offered);
  // When provider auto-switching is allowed and the default/last provider has all quota burned, skip to a provider with room.
  const keep = (choice: ModelChoice | null | undefined) => (choice && (!available || available(choice.provider, choice.model) || !healthy?.length) ? choice : null);
  const candidates = [keep(picked), keep(lastChoice), firstChoice, picked, lastChoice];
  return fresh ? (candidates.find(has) ?? null) : (candidates.find(Boolean) ?? null);
}

/**
 * `choice` at an effort its model has: none picked, its default; one it lacks, the nearest, once its agent's list is fresh
 * (`freshOf`), as a cached one may not name the model's efforts yet. The same object where nothing changes.
 */
export function reconcileEffort(choice: ModelChoice | null, groups: readonly ModelGroup[] | null | undefined, freshOf: (provider: string) => boolean): ModelChoice | null {
  const model = choice && groups?.find((group) => group.provider === choice.provider)?.models.find((each) => each.id === choice.model);
  if (!choice || !model || (choice.effort && !freshOf(choice.provider))) return choice;
  const effort = fitEffort(choice.effort, model);
  return effort === choice.effort ? choice : { ...choice, effort };
}
