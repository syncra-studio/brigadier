import { type KeyboardEvent, type ReactNode, type RefObject, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";

import { Check, ChevronDown, MagnifyingGlassSmSearch, Star, StarFilled } from "../../icons";
import { useAccounts, useNow } from "../../accounts/api";
import { UsageFoot, usageOf } from "../../accounts/usage-menu";
import { tightest, tone } from "../../accounts/usage";
import { accountName, maskEmails, visibleAccounts } from "../../../../shared/accounts";
import { keysOf, matches } from "../../shortcuts";
import { cx } from "../cx";
import { Kbd } from "../kbd";
import { itemBase } from "../menu";
import { RowAction } from "../row-action";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip";
import { EffortMenu } from "./effort-menu";
import { fuzzyMatch, MatchedText } from "./menus";
import { type Model, type ModelGroup, type PickerProps, ProviderMark } from "./model-picker";
import { effortOf, favorites, isOld as old, type Quota, star } from "../../../../shared/session/model";
import { agentUsed, MODEL_WORDS, noMatch, notSetUp, showOlder } from "../../../../shared/session/composer";
import { SwitchAgentDialog } from "./switch-agent";

type Row = { group: ModelGroup; model: Model };
const keyOf = ({ group, model }: Row) => `${group.provider}/${model.id}`;
const FAVORITES = "favorites";
/** The tab last browsed, in any of these menus, kept across launches. */
const TAB = "model-tab";
/** The cursor on the account row under the models. */
const FOOT = "foot";

type ColumnsProps = PickerProps & { close: () => void };

/** The menu's state: the agent browsed, the search, the row under the keyboard, picks. */
function useColumns({ groups, value, onChange, close, asksSwitch = true }: ColumnsProps) {
  const stars = useSyncExternalStore(favorites.subscribe, favorites.get);
  const all: Row[] = groups.flatMap((each) => (each.unavailable ? [] : each.models.map((model) => ({ group: each, model }))));
  const inUseKey = `${value.provider}/${value.model}`;
  const used = all.find((row) => keyOf(row) === inUseKey) ?? null;
  // It opens on the tab last browsed, else the chat's agent, its model marked [D134]; a value no agent lists (Add model's nothing yet) browses the first agent.
  const [tab, setTab] = useState(() => {
    const last = localStorage.getItem(TAB);
    return last === FAVORITES ? last : (groups.find((each) => each.provider === last) ?? groups.find((each) => each.provider === value.provider) ?? groups[0])?.provider;
  });
  const [query, setQuery] = useState("");
  // An older model in use opens its agent's Older models, so it shows among them.
  const [opened, setOpened] = useState<readonly string[]>(() => (used?.model.legacy ? [value.provider] : []));
  const [switching, setSwitching] = useState<PickerProps["value"] | null>(null);
  const [cursor, setCursor] = useState<string | null>(inUseKey);
  const field = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const group = groups.find((each) => each.provider === tab) ?? null;
  const needle = query.trim();
  const rows = needle
    ? all.map((row) => ({ row, rank: fuzzyMatch(row.model.name, needle)?.rank })).filter((each) => each.rank !== undefined).toSorted((a, b) => a.rank! - b.rank!).map((each) => each.row)
    : tab === FAVORITES
      ? all.filter((row) => stars.includes(keyOf(row)))
      : all.filter((row) => row.group.provider === tab).toSorted((a, b) => Number(a.model.legacy ?? false) - Number(b.model.legacy ?? false));
  const isOld = (row: Row) => !needle && tab !== FAVORITES && old(row.model, keyOf(row) === inUseKey, stars.includes(keyOf(row)));
  const hidden = rows.filter(isOld).length;
  // Each agent's fold opens on its own, as the old app's did.
  const older = Boolean(tab && opened.includes(tab));
  const setOlder = (open: boolean) => setOpened((now) => (open ? [...now, tab!] : now.filter((each) => each !== tab)));
  const shown = older ? rows : rows.filter((row) => !isOld(row));
  const found = shown.findIndex((row) => keyOf(row) === cursor);
  const onFoot = cursor === FOOT;
  const at = onFoot ? -1 : found < 0 && shown.length ? 0 : found;
  const foot = () => root.current?.querySelector<HTMLElement>("[data-part=foot]");
  const inUse = (row: Row) => keyOf(row) === inUseKey;

  /** Picks a model and closes. Within the agent a new model keeps the effort when it has that level, else takes its own default. */
  const pick = ({ group, model }: Row) => {
    const effort = effortOf(model, group.provider, value, inUse({ group, model }));
    const choice = { provider: group.provider, model: model.id, effort, ...(model.fast && value.fast ? { fast: true } : {}) };
    setCursor(keyOf({ group, model }));
    if (group.provider !== value.provider && asksSwitch) return setSwitching(choice);
    onChange(choice);
    close();
  };
  // ⌘1–9 pick the first nine while it's open; the sidebar's own are off then (shell/titlebar's `blocked`).
  useEffect(() => {
    const press = (event: globalThis.KeyboardEvent) => {
      const row = matches(event, "show-session") && !switching && shown[Number(/[1-9]$/.exec(event.code)?.[0]) - 1];
      if (!row) return;
      event.preventDefault();
      event.stopPropagation();
      pick(row);
    };
    window.addEventListener("keydown", press, true);
    return () => window.removeEventListener("keydown", press, true);
  });
  const browse = (next: string) => {
    setTab(next);
    localStorage.setItem(TAB, next);
    setQuery("");
    setCursor(inUseKey);
  };
  const tabs = [FAVORITES, ...groups.map((each) => each.provider)];
  /** The agent before or after the one browsed, as ← → go. */
  const step = (by: number) => {
    const next = tabs[Math.min(tabs.length - 1, Math.max(0, tabs.indexOf(tab ?? FAVORITES) + by))]!;
    browse(next);
    return next;
  };
  useEffect(() => {
    root.current?.querySelector("[data-part=models] [data-highlighted]")?.scrollIntoView({ block: "nearest" });
  }, [cursor, tab, needle]);
  /** In the search: ↑ ↓ the models and the account row under them, Enter picks or opens it, ← → the agents while it's empty, Esc clears it first. */
  const searchKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    const by = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    const next = shown[Math.min(shown.length - 1, Math.max(0, (onFoot ? shown.length : at) + by))];
    if (by) setCursor(by > 0 && (onFoot || at === shown.length - 1) && foot() ? FOOT : next ? keyOf(next) : null);
    else if (onFoot && (event.key === "Enter" || event.key === "ArrowRight")) foot()?.click();
    else if (event.key === "Enter" && shown[at]) pick(shown[at]);
    else if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !query) step(event.key === "ArrowLeft" ? -1 : 1);
    else if (event.key === "Escape" && query) {
      event.stopPropagation();
      setQuery("");
    } else return;
    event.preventDefault();
  };
  /** On the chips ← → move and choose; ↓ goes back to the search. */
  const chipKeys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "ArrowDown") field.current?.focus();
    else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const next = step(event.key === "ArrowLeft" ? -1 : 1);
      event.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
    } else return;
    event.preventDefault();
  };
  return { id, stars, tab, browse, group, query, setQuery, needle, shown, hidden, older, setOlder, at, onFoot, setCursor, used, inUse, pick, field, root, searchKeys, chipKeys, switching, setSwitching };
}
type Picker = ReturnType<typeof useColumns>;

/** The search over every agent's models. */
function Search({ picker }: { picker: Picker }) {
  return (
    <label className="flex h-8 shrink-0 cursor-text items-center gap-2 px-2 text-label">
      <MagnifyingGlassSmSearch aria-hidden className="size-icon-sm shrink-0 text-muted-foreground" />
      <input
        ref={picker.field}
        value={picker.query}
        onChange={(event) => (picker.setQuery(event.target.value), picker.setCursor(null))}
        onKeyDown={picker.searchKeys}
        placeholder={MODEL_WORDS.search}
        aria-label={MODEL_WORDS.search}
        aria-controls={picker.id}
        aria-activedescendant={picker.onFoot ? `${picker.id}-foot` : picker.at >= 0 ? `${picker.id}-${picker.at}` : undefined}
        autoComplete="off"
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-placeholder"
      />
    </label>
  );
}

/** Each signed-in account's limits for an agent, as Providers and the sidebar read them, else as its list says [D337]. */
function useQuotas() {
  const accounts = useAccounts().agents;
  return (group: ModelGroup): Quota[] | null => {
    const found = accounts?.find((each) => each.name === group.provider);
    const fromAccounts: Quota[] | null = found?.accounts
      ? visibleAccounts(found)
          .filter((account) => account.check.signed_in === true)
          .map((account) => ({ account: account.id, name: accountName(account), limits: account.usage ?? account.check.usage ?? [] }))
      : found?.usage?.length
        ? [{ account: "", name: found.label, limits: found.usage }]
        : null;
    return fromAccounts?.length ? fromAccounts : (group.usage ?? null);
  };
}

/** An account's tightest live limit, used share; null while none is known. */
const topOf = (quota: Quota, now: number) => tightest(quota.limits.flatMap((limit) => (limit.used === null ? [] : [{ ...limit, used: limit.used }])), now);

const RADIUS = 9;
const ROUND = 2 * Math.PI * RADIUS;

/** A mark ringed by how much of its agent is used, red near the limit; a plain disc when nothing is known. */
function Ring({ used, children }: { used: number | null; children: ReactNode }) {
  const colour = used === null ? "" : tone(used).text === "text-foreground" ? "text-muted-foreground" : tone(used).text;
  return (
    <span className={cx("relative grid size-5 shrink-0 place-items-center rounded-full", used === null && "bg-fill", colour)}>
      {used !== null && (
        <svg aria-hidden viewBox="0 0 20 20" className="absolute inset-0 size-5">
          <circle cx="10" cy="10" r={RADIUS} fill="none" strokeWidth="1.5" className="usage-ring-track" />
          <circle cx="10" cy="10" r={RADIUS} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeDasharray={`${((Math.min(100, used) / 100) * ROUND).toFixed(2)} ${ROUND.toFixed(2)}`} transform="rotate(-90 10 10)" />
        </svg>
      )}
      <span className="grid size-3 place-items-center text-foreground">{children}</span>
    </span>
  );
}

const CHIP = cx(
  "flex h-6.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-capsule px-0.75 text-xs whitespace-nowrap text-muted-foreground opacity-80 outline-none",
  "transition-all hover:opacity-100 focus-visible:focus-ring aria-pressed:bg-selection aria-pressed:pe-2.5 aria-pressed:font-semibold aria-pressed:text-foreground aria-pressed:opacity-100",
);

/** The agents as round chips, Favorites first, each ringed by its usage; the one browsed shows its name and share. */
function Chips({ picker, groups, value, usageFor }: ColumnsProps & { picker: Picker }) {
  const quotas = useQuotas();
  const accounts = useAccounts().agents;
  const now = useNow();
  const on = (id: string) => !picker.needle && picker.tab === id;
  const chip = (id: string, label: string, ring: ReactNode, tip: ReactNode, extra?: ReactNode, dim = false) => (
    <Tooltip key={id}>
      <TooltipTrigger
        render={
          <button type="button" data-tab={id} aria-label={label} aria-pressed={on(id)} tabIndex={on(id) ? 0 : -1} onClick={() => picker.browse(id)} className={cx(CHIP, dim && "opacity-50")}>
            {ring}
            {on(id) && <span>{label}</span>}
            {on(id) && extra}
          </button>
        }
      />
      <TooltipContent side="top">{tip}</TooltipContent>
    </Tooltip>
  );
  return (
    <div role="toolbar" aria-label="Agents" onKeyDown={picker.chipKeys} className="flex shrink-0 gap-1 overflow-x-auto px-1.5 pt-0.5 pb-1.5 hide-scrollbar">
      {chip(FAVORITES, MODEL_WORDS.favorites, <Ring used={null}><Star className="size-3" /></Ring>, MODEL_WORDS.favorites)}
      {groups.map((group) => {
        const tops = (quotas(group) ?? []).map((quota) => ({ quota, top: topOf(quota, now) }));
        // The account the foot row names, where there is one; else the most used.
        const mine = usageFor?.(group.provider);
        const used = mine
          ? (usageOf(accounts, group.provider, group.provider === value.provider ? value.model : null, mine.account, now).top?.used ?? null)
          : tops.reduce<number | null>((most, { top }) => (top && (most === null || top.used > most) ? top.used : most), null);
        const tip = group.unavailable ? `${group.label}: ${group.unavailable === "install" ? "not installed" : "not signed in"}` : (
          <span className="flex flex-col">
            <span>{group.label}</span>
            {tops.map(({ quota, top }) => (
              <span key={quota.account} className="text-muted-foreground tabular-nums">{agentUsed(maskEmails(quota.name), top?.used ?? null)}{top ? ` · ${top.name}` : ""}</span>
            ))}
          </span>
        );
        return chip(
          group.provider,
          group.short ?? group.label,
          <Ring used={group.unavailable ? null : used}><ProviderMark mark={group.mark} className="size-3" /></Ring>,
          tip,
          used !== null && <span className={cx("-ms-0.5 font-medium", used >= 80 ? tone(used).text : "text-muted-foreground")}>{used}%</span>,
          Boolean(group.unavailable),
        );
      })}
    </div>
  );
}

/** Just outside the picker's glass, where a menu opened in it is still inside: drawn in the glass, it couldn't blur the page. */
const beside = (root: RefObject<HTMLElement | null>): RefObject<HTMLElement | null> => ({
  get current() {
    return root.current?.closest<HTMLElement>("[data-slot=model-popover]")?.parentElement ?? root.current;
  },
});

const JUMP = keysOf("show-session")[0]!;
const STAR_ON = "text-glyph-5";
const NOTE = "px-2 py-3 text-xs text-placeholder";

/** The models of the agent browsed, the starred ones, or the search's matches. */
function Models({ picker, onSetUp, providerNames }: ColumnsProps & { picker: Picker }) {
  const { group, shown, needle, tab } = picker;
  const mixed = Boolean(needle) || tab === FAVORITES;
  return (
    <div id={picker.id} data-part="models" role="listbox" aria-label="Models" className="flex max-h-79 min-h-45 flex-col gap-px overflow-y-auto scroll-edge-fade edge-fade-group">
      {!needle && !group?.loading && group?.unavailable && <NotSetUp group={group} onSetUp={onSetUp} />}
      {shown.map((row, index) => {
        const key = keyOf(row);
        const used = picker.inUse(row);
        const starred = picker.stars.includes(key);
        return (
          // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus -- the search field's keys move and pick
          <div
            key={key}
            id={`${picker.id}-${index}`}
            role="option"
            aria-selected={used}
            data-highlighted={index === picker.at || undefined}
            onMouseMove={() => index !== picker.at && picker.setCursor(key)}
            className={cx(itemBase, "group/row shrink-0 gap-2.25 pe-2")}
            onClick={() => picker.pick(row)}
          >
            <ProviderMark mark={row.group.mark} className="size-icon-md" />
            <span className="min-w-0 truncate">{needle ? <MatchedText text={row.model.name} query={needle} hit="font-semibold text-foreground" /> : row.model.name}</span>
            {mixed && providerNames && <span className="shrink-0 text-xs text-muted-foreground">{row.group.short ?? row.group.label}</span>}
            {row.model.legacy && mixed && <span className="shrink-0 text-xs text-placeholder">{MODEL_WORDS.older}</span>}
            <span className="flex-1" />
            {used && <Check aria-label={MODEL_WORDS.inUse} className="size-icon-sm text-foreground" />}
            <RowAction
              aria-label={starred ? MODEL_WORDS.unstar : MODEL_WORDS.star}
              aria-pressed={starred}
              className={cx(!starred && "opacity-0 group-hover/row:opacity-100 group-data-highlighted/row:opacity-100")}
              onClick={(event) => (event.stopPropagation(), star(key))}
            >
              {starred ? <StarFilled className={STAR_ON} /> : <Star />}
            </RowAction>
            {index < 9 && <Kbd className="shrink-0">{JUMP.replace("1–9", `${index + 1}`)}</Kbd>}
          </div>
        );
      })}
      {picker.hidden > 0 && (
        <button type="button" aria-expanded={picker.older} onClick={() => picker.setOlder(!picker.older)} className={cx(itemBase, "shrink-0 gap-2.25 pe-2 text-start text-muted-foreground hover:bg-fill focus-visible:focus-ring")}>
          <ChevronDown aria-hidden className={cx("transition-transform", picker.older && "rotate-180")} />
          {showOlder(picker.hidden)}
        </button>
      )}
      {!needle && group?.loading && <p role="status" className={NOTE}>Checking models…</p>}
      {!needle && group && !group.loading && !group.unavailable && shown.length === 0 && <p className={NOTE}>{MODEL_WORDS.noneListed}</p>}
      {needle && shown.length === 0 && <p className={NOTE}>{noMatch(needle)}</p>}
      {!needle && tab === FAVORITES && shown.length === 0 && <p className={NOTE}>{MODEL_WORDS.noFavorites}</p>}
    </div>
  );
}

const SETUP_BUTTON = "flex h-control-sm shrink-0 cursor-pointer items-center rounded-capsule bg-control px-3 text-label font-medium text-foreground hover:bg-selection focus-visible:focus-ring";

function NotSetUp({ group, onSetUp }: { group: ModelGroup; onSetUp?: (provider: string) => void }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-4 text-center text-label text-muted-foreground">
      <ProviderMark mark={group.mark} className="size-icon-mark opacity-picker-dim" />
      <p>{notSetUp(group.label, group.unavailable)}</p>
      {onSetUp && (
        <button type="button" aria-label={`Set up ${group.label}`} className={SETUP_BUTTON} onClick={() => onSetUp(group.provider)}>
          Set up
        </button>
      )}
    </div>
  );
}

/**
 * The account on the agent browsed, under its models: where the caller gives its usage, the row that opens the account
 * menu (usage-menu); else its login, half hidden [D133], and the account picker where there is one.
 */
function Account({ picker, login, accountPicker, usageFor, value }: ColumnsProps & { picker: Picker }) {
  const group = !picker.needle ? picker.group : null;
  const name = group && login?.provider === group.provider ? login.name : null;
  const usage = group && usageFor?.(group.provider);
  if (group && usage) {
    return (
      <UsageFoot
        id={`${picker.id}-foot`}
        provider={group.provider}
        model={group.provider === value.provider ? value.model : null}
        usage={usage}
        login={name ?? undefined}
        container={beside(picker.root)}
        back={picker.field}
        highlighted={picker.onFoot}
        onHover={() => picker.setCursor(FOOT)}
      />
    );
  }
  const choose = group && accountPicker?.(group, picker.root);
  if (!name && !choose) return null;
  return (
    <div className="flex min-h-8 shrink-0 items-center justify-between gap-2 px-2 text-xs text-muted-foreground">
      <span title={name ?? undefined} className="min-w-0 truncate">{name ?? MODEL_WORDS.account}</span>
      {choose}
    </div>
  );
}

/**
 * The model picker's menu [D84, D89, D91], the owner's drawing B: one search over every agent's models; the agents as
 * round chips ringed by their usage, Favorites first, opening on the chat's agent [D134]; that agent's models with
 * stars, ⌘1–9 and its Older models; and under them its account. A pick closes it. An agent not installed or not signed in is
 * dimmed, with Set up in place of its models. Another agent's model asks "Switch to X?" first. The effort and Fast are
 * their own menu (effort-menu): beside the composer's pill, else at this menu's foot.
 */
export function ModelColumns(props: ColumnsProps) {
  const picker = useColumns(props);
  const { groups, value, onChange, close, efforts = true, apart } = props;
  return (
    <div ref={picker.root} data-slot="model-picker" className="flex w-83 max-w-available flex-col p-1.5">
      <Search picker={picker} />
      <Chips picker={picker} {...props} />
      <Models picker={picker} {...props} />
      <Account picker={picker} {...props} />
      {efforts && !apart && picker.used && (
        <div className="mt-1 flex h-9 shrink-0 items-center justify-between gap-2 rounded-menu-item bg-fill-faint ps-2 pe-1 text-xs text-muted-foreground">
          {MODEL_WORDS.effort}
          <EffortMenu groups={groups} value={value} onChange={(choice) => (onChange(choice), close())} container={beside(picker.root)} />
        </div>
      )}
      <SwitchAgentDialog
        to={picker.switching && (groups.find((each) => each.provider === picker.switching?.provider)?.label ?? picker.switching.provider)}
        onCancel={() => picker.setSwitching(null)}
        onConfirm={() => {
          if (picker.switching) onChange(picker.switching);
          picker.setSwitching(null);
          close();
        }}
      />
    </div>
  );
}
