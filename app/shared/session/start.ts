import { accountChoices, accountId, hasRoom, maskEmails, providerHasRoom, type SwitchAgent } from "../accounts";
import { fuzzyMatch } from "../menus";
import type { Drafts } from "./draft";
import { choiceOf, isOld, listedAs, type Model, type ModelChoice, type ModelGroup, type ModelRow, reconcileEffort, startModel } from "./model";
import { failure, type Runner } from "./run";

// What the model pill and Start's agent pick share, for both apps [D58]: a pick's set in order, its login's name, and
// the agent picked for the next message.

const settling = new Map<string, Promise<void>>();
/** Once session `id`'s model and level picks so far are in: a message goes after them, on what was picked. */
export const modelSetSettled = (id: string) => settling.get(id) ?? Promise.resolve();
/** Runs a model or level pick in click order per session, so rapid picks never cross and a message waits for them. */
export function trackSet<T>(id: string, task: () => Promise<T>): Promise<T> {
  const ran = (settling.get(id) ?? Promise.resolve()).then(task);
  const next = ran.then(() => {}, () => {});
  settling.set(id, next);
  void next.finally(() => settling.get(id) === next && settling.delete(id));
  return ran;
}
export const trackLevel = trackSet;

/** Start `cid`, which Rust gave back: its words and files are draft `key`'s again, over what's typed since; with none named, Rust's draft has them already. */
export function startBack({ takeBack, resyncDraft }: Pick<Drafts, "takeBack" | "resyncDraft">, run: Runner, key: string, cid: string, reply: Record<string, any>): void {
  if (!Array.isArray(reply.parts)) return void resyncDraft(run, key);
  takeBack(run, key, { cid, parts: reply.parts, attachmentIds: reply.attachmentIds ?? [], error: reply.ok ? undefined : failure(reply), signIn: reply.error === "sign_in", typed: reply.typed });
}

/** Login `account` of agent `provider` as the sheet names it, "who (Agent)"; the chat's own, by its CLI's label, half hidden [D127, D133]. */
export function loginName(accounts: readonly SwitchAgent[] | null | undefined, groups: readonly ModelGroup[] | null | undefined, row: ModelRow | undefined, account: string, provider = row?.backend ?? ""): string {
  const agent = accounts?.find((each) => each.name === provider && each.accounts);
  const choices = agent ? accountChoices(agent) : [];
  const who = choices.find((each) => each.value === accountId(agent, account))?.label ?? (provider === row?.backend ? maskEmails(row?.account_label ?? "") : "");
  const label = groups?.find((each) => each.provider === provider)?.label ?? provider;
  return who ? `${who} (${label})` : label;
}

/** The agent or login the next message goes to, named for "‹it› after this turn" [D98]; null when none is picked. */
export function pickedLabel(row: ModelRow | undefined, groups: readonly ModelGroup[] | null | undefined, nameOf: (account: string, provider: string) => string): string | null {
  const picked = row?.picked;
  if (!picked) return null;
  if (picked.to_label) return maskEmails(picked.to_label);
  if (picked.account != null) return nameOf(picked.account, picked.backend);
  return groups?.find((group) => group.provider === picked.backend)?.label ?? picked.backend;
}

/** Each model's name by "agent/id", as lists came: finds a pick under the id another login lists the same model by. */
export const seenNames = new Map<string, string>();
/** Keeps the names of the models a list names. */
export const noteNames = (groups: readonly ModelGroup[] | null | undefined) => groups?.forEach((group) => group.models.forEach((each) => seenNames.set(`${group.provider}/${each.id}`, each.name)));
/** The login each pick was made on, as its list named it: one another login doesn't offer gives way to its start model. */
export const pickedOn = new WeakMap<ModelChoice, string | null | undefined>();

/** What a new chat starts on, for Home and the phone's New chat alike [D129, D161]. */
export type StartIn<G extends ModelGroup = ModelGroup> = {
  groups: readonly G[] | null | undefined;
  /** Whether an agent's own check is in (one not listed has none to wait for). */
  freshOf: (provider: string | undefined) => boolean;
  /** Picked in this draft, while Rust still keeps it (or kept here, `keepsLocal`). */
  pinned: ModelChoice | null;
  /** Rust's pick for the project, none where the draft keeps its own. */
  saved: ModelChoice | null | undefined;
  project: { default_agent?: string | null; default_model?: string | null; default_effort?: string | null } | undefined;
  /** The project's last chat, what it ran on. */
  last: Pick<ModelRow, "backend" | "model" | "effort" | "picked"> | undefined;
  /** The login an agent starts on: one picked here, else the project's; none, Automatic (Rust's, by usage). */
  accountFor: (provider: string) => string | undefined;
  /** A login by its id, as the agent's list names it, to compare. */
  sameLogin: (provider: string, account: string | null | undefined) => string | null | undefined;
  /** With agent switching, whether an agent has room left, on a model where known (`startRoom`). */
  available?: (provider: string, model?: string | null) => boolean;
  /** An agent picked here by its login, no model yet: it starts on that agent. */
  chosen?: string;
};

/**
 * A new chat's agent and model: the project's own, else the one picked (Rust's), else the project's last chat's, else
 * the first an agent offers; only a model the list still has counts [D129]. A pick made on another login that this
 * one doesn't offer, even by name, gives way to its start model. An agent fixed (the project's, or a login picked)
 * offers only its own models.
 */
export function startChoice<G extends ModelGroup>({ groups, freshOf, pinned, saved, project, last, accountFor, sameLogin, available, chosen }: StartIn<G>) {
  noteNames(groups);
  const lastChoice = last ? choiceOf(last as ModelRow) : null;
  const pinnedGroup = groups?.find((each) => each.provider === pinned?.provider);
  const asListed = listedAs(pinned, groups, seenNames);
  const gone = Boolean(pinned && pickedOn.has(pinned) && sameLogin(pinned.provider, pickedOn.get(pinned)) !== sameLogin(pinned.provider, pinnedGroup?.account) && freshOf(pinned.provider)
    && pinnedGroup && !pinnedGroup.unavailable && !pinnedGroup.models.some((each) => each.id === asListed?.model));
  const picked = gone ? (startModel(null, undefined, [pinnedGroup!], true) ?? asListed) : asListed;
  const wish = picked ?? saved ?? null;
  const projectDefault = wish || chosen || (available && project?.default_agent && !available(project.default_agent, project.default_model)) ? undefined : (project?.default_agent ?? undefined);
  const preferred = picked?.provider ?? chosen ?? projectDefault ?? wish?.provider ?? lastChoice?.provider;
  const fixed = projectDefault != null || (preferred !== undefined && accountFor(preferred) !== undefined);
  const offered = fixed ? groups?.filter((each) => each.provider === preferred) : groups;
  // The project's own model and effort, until one is picked here; one no longer listed falls back as before.
  const own: ModelChoice | null = projectDefault && project?.default_model ? { provider: projectDefault, model: project.default_model, effort: project.default_effort ?? null } : null;
  const candidate = own ?? (!fixed || wish?.provider === preferred ? wish : null);
  // Only every offered agent's own check can disprove a fallback; an explicit pick stays until changed [D129].
  const fresh = Boolean(offered?.length && offered.every((each) => freshOf(each.provider)));
  const selected = picked ?? startModel(candidate, !fixed || lastChoice?.provider === preferred ? last : undefined, offered, fresh, seenNames, available) ?? (fixed ? candidate : null);
  const listedModel = groups?.find((group) => group.provider === selected?.provider)?.models.find((model) => model.id === selected?.model);
  const model = reconcileEffort(selected, groups, freshOf);
  const agent = groups?.find((group) => group.provider === model?.provider);
  const badPick = Boolean(picked && freshOf(picked.provider) && (!agent || agent.unavailable || !listedModel));
  return { picked, preferred, projectDefault, fixed, offered, candidate, fresh, model, agent, listedModel, badPick };
}

/**
 * What a new chat asks of the logins' room, by Rust's word on each (`hasRoom`). `available`: with agents switching by
 * themselves, whether one has room. `projectLogin`: the project's own login on an agent; where logins switch by
 * themselves, one with no room for the model a chat would start on (`wish`, else the project's) gives way to Rust's pick.
 */
export function startRoom({ accounts, project, wish, switchAgents, switchAccounts, now }: { accounts: readonly SwitchAgent[] | null | undefined; project: { default_agent?: string | null; default_account?: string | null; default_model?: string | null } | null | undefined; wish: ModelChoice | null | undefined; switchAgents: boolean; switchAccounts: boolean; now: number }) {
  const agentOf = (provider: string) => accounts?.find((each) => each.name === provider);
  const available = switchAgents && accounts?.length ? (provider: string, model?: string | null) => providerHasRoom(agentOf(provider), now, model) : undefined;
  const projectLogin = (provider: string): string | undefined => {
    const raw = project?.default_agent === provider ? project.default_account ?? undefined : undefined;
    if (raw === undefined || !(switchAccounts || switchAgents)) return raw;
    const own = agentOf(provider);
    const login = own?.accounts?.list.find((each) => each.id === accountId(own, raw));
    return login && !hasRoom(login, now, wish?.provider === provider ? wish.model : project?.default_model) ? undefined : raw;
  };
  return { available, projectLogin };
}

/** A model picker's row: a model and its agent. */
export type PickerRow = { group: ModelGroup; model: Model };
export const pickerKey = ({ group, model }: PickerRow) => `${group.provider}/${model.id}`;
/** The picker's Favorites tab. */
export const FAVORITES = "favorites";

/**
 * A model picker's rows, as both apps' pickers list them: a search across every agent, best match first; else the
 * starred (`FAVORITES`) or the agent browsed, older models last and folded under Older models (`hidden` of them) unless
 * opened, in use or starred.
 */
export function pickerRows(groups: readonly ModelGroup[], { tab, needle, stars, inUseKey, opened }: { tab: string | undefined; needle: string; stars: readonly string[]; inUseKey: string | null; opened: readonly string[] }) {
  const all: PickerRow[] = groups.flatMap((each) => (each.unavailable ? [] : each.models.map((model) => ({ group: each, model }))));
  const used = all.find((row) => pickerKey(row) === inUseKey) ?? null;
  const rows = needle
    ? all.map((row) => ({ row, rank: fuzzyMatch(row.model.name, needle)?.rank })).filter((each) => each.rank !== undefined).sort((a, b) => a.rank! - b.rank!).map((each) => each.row)
    : tab === FAVORITES
      ? all.filter((row) => stars.includes(pickerKey(row)))
      : all.filter((row) => row.group.provider === tab).sort((a, b) => Number(a.model.legacy ?? false) - Number(b.model.legacy ?? false));
  const old = (row: PickerRow) => !needle && tab !== FAVORITES && isOld(row.model, pickerKey(row) === inUseKey, stars.includes(pickerKey(row)));
  const older = Boolean(tab && opened.includes(tab));
  return { all, used, rows, hidden: rows.filter(old).length, older, shown: older ? rows : rows.filter((row) => !old(row)) };
}
