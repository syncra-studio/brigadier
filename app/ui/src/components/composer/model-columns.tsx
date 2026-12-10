import { type KeyboardEvent, type ReactElement, type ReactNode, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";

import { Bolt, Check, ChevronDown, MagnifyingGlassSmSearch, Star, StarFilled } from "../../icons";
import { useAccounts } from "../../accounts/api";
import { accountName, visibleAccounts } from "../../../../shared/accounts";
import { keysOf, matches } from "../../shortcuts";
import { cx } from "../cx";
import { Kbd } from "../kbd";
import { itemBase } from "../menu";
import { RowAction } from "../row-action";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip";
import { fuzzyMatch, MatchedText } from "./menus";
import { effortLabel, type Model, type ModelGroup, type PickerProps, ProviderMark } from "./model-picker";
import { effortOf, favorites, isOld as old, star } from "../../../../shared/session/model";
import { MODEL_WORDS, noFast, noMatch, notSetUp, showOlder } from "../../../../shared/session/composer";
import { type Quota, QuotaUsed } from "./quota-lines";
import { SwitchAgentDialog } from "./switch-agent";

type Row = { group: ModelGroup; model: Model };
const keyOf = ({ group, model }: Row) => `${group.provider}/${model.id}`;
const FAVORITES = "favorites";

export type ColumnsProps = PickerProps & { close: () => void };

/** The menu's state: the agent browsed, the search, the row under the keyboard, picks. */
function useColumns({ groups, value, onChange, close, asksSwitch = true, providerNames }: ColumnsProps) {
  const stars = useSyncExternalStore(favorites.subscribe, favorites.get);
  const all: Row[] = groups.flatMap((each) => (each.unavailable ? [] : each.models.map((model) => ({ group: each, model }))));
  const inUseKey = `${value.provider}/${value.model}`;
  const used = all.find((row) => keyOf(row) === inUseKey) ?? null;
  // It opens on the chat's agent, its model and level marked [D134]; a value no agent lists (Add model's nothing yet) browses the first agent.
  const [tab, setTab] = useState(() => (groups.find((each) => each.provider === value.provider) ?? groups[0])?.provider);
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
  const at = found < 0 && needle ? 0 : found;

  /** The row the third column is about: the highlighted one, else the model in use. */
  const inHand = shown[at] ?? (providerNames && !needle && group && used?.group.provider !== group.provider ? shown[0] ?? null : used);
  const inUse = (row: Row) => keyOf(row) === inUseKey;

  /**
   * Picks a model, with a level or Fast where one was clicked, and closes; Fast (`stay`) keeps it open. Within the agent
   * a new model keeps the effort when it has that level, else takes its own default.
   */
  const pick = ({ group, model }: Row, also: { effort?: string; fast?: boolean } = {}, stay = false) => {
    const same = group.provider === value.provider;
    const effort = effortOf(model, group.provider, value, inUse({ group, model }), also.effort);
    const choice = { provider: group.provider, model: model.id, effort, ...(model.fast && (also.fast ?? value.fast) ? { fast: true } : {}) };
    setCursor(keyOf({ group, model }));
    if (!same && asksSwitch) return setSwitching(choice);
    onChange(choice);
    if (!stay) close();
  };
  // ⌘1–9 pick the first nine while it's open; the tabs' own keys are off then (shell/titlebar's `blocked`).
  useEffect(() => {
    const press = (event: globalThis.KeyboardEvent) => {
      const row = matches(event, "show-tab") && !switching && shown[Number(/[1-9]$/.exec(event.code)?.[0]) - 1];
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
    setQuery("");
    setCursor(inUseKey);
  };
  const focusOn = (part: string) => {
    const box = root.current?.querySelector(`[data-part=${part}]`);
    (box?.querySelector<HTMLElement>("[tabindex='0'], [aria-checked=true], [aria-pressed=true]") ?? box?.querySelector<HTMLElement>("button:not(:disabled)"))?.focus();
  };
  useEffect(() => {
    root.current?.querySelector("[data-part=models] [data-highlighted]")?.scrollIntoView({ block: "nearest" });
  }, [cursor, tab, needle]);
  /** In the search: ↑ ↓ the models, Enter picks, ← the agents, → the effort levels. */
  const searchKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    const next = shown[Math.min(shown.length - 1, Math.max(0, at + step))];
    if (step) setCursor(next ? keyOf(next) : null);
    else if (event.key === "Enter" && shown[at]) pick(shown[at]);
    else if (event.key === "ArrowLeft" && !query) focusOn("agents");
    else if (event.key === "ArrowRight" && event.currentTarget.selectionStart === query.length) focusOn("effort");
    else if (event.key === "Escape" && query) {
      event.stopPropagation();
      setQuery("");
    } else return;
    event.preventDefault();
  };
  /** In the agents ↑ ↓ move and choose; in the effort levels they only move, as a pick closes. Sideways goes back to the search. */
  const columnKeys = (out: "ArrowLeft" | "ArrowRight") => (event: KeyboardEvent<HTMLElement>) => {
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-item]:not(:disabled)")];
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (event.key === out) field.current?.focus();
    else if (step) {
      const next = items[Math.min(items.length - 1, Math.max(0, items.indexOf(event.target as HTMLElement) + step))];
      next?.focus();
      if (out === "ArrowRight") next?.click();
    } else return;
    event.preventDefault();
  };
  return { id, stars, tab, browse, group, query, setQuery, needle, shown, hidden, older, setOlder, at, setCursor, used, inHand, inUse, pick, field, root, searchKeys, columnKeys, switching, setSwitching };
}
type Picker = ReturnType<typeof useColumns>;

const Tip = ({ tip, side = "left", children }: { tip: ReactNode; side?: "left" | "top" | "right"; children: ReactElement }) => (
  <Tooltip>
    <TooltipTrigger render={children} />
    <TooltipContent side={side}>{tip}</TooltipContent>
  </Tooltip>
);

/** The search over every agent's models. */
function Search({ picker, className }: { picker: Picker; className?: string }) {
  return (
    <label className={cx("flex shrink-0 cursor-text items-center gap-2 text-label", className)}>
      <MagnifyingGlassSmSearch aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />
      <input
        ref={picker.field}
        value={picker.query}
        onChange={(event) => (picker.setQuery(event.target.value), picker.setCursor(null))}
        onKeyDown={picker.searchKeys}
        placeholder={MODEL_WORDS.search}
        aria-label={MODEL_WORDS.search}
        aria-controls={picker.id}
        aria-activedescendant={picker.at >= 0 ? `${picker.id}-${picker.at}` : undefined}
        autoComplete="off"
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-placeholder"
      />
    </label>
  );
}

const JUMP = keysOf("show-tab")[0]!;
const STAR_ON = "text-glyph-5";

/** The models of the agent browsed, the starred ones, or the search's matches. */
function Models({ picker, onSetUp, providerNames }: ColumnsProps & { picker: Picker }) {
  const { group, shown, needle, tab } = picker;
  const mixed = Boolean(needle) || tab === FAVORITES;
  // Whether the pointer chose the row: coming in sideways from the agents, it takes the row it lands on.
  const pointed = useRef(false);
  const note = "px-2 py-1.5 text-label text-muted-foreground";
  return (
    <div id={picker.id} data-part="models" role="listbox" aria-label="Models" onMouseLeave={() => (pointed.current = false)} className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto p-1 scroll-edge-fade edge-fade-group">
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
            // A move to the right keeps the row: the pointer is on its way to the effort levels.
            onMouseMove={(event) => {
              if (pointed.current && event.movementX > Math.abs(event.movementY)) return;
              pointed.current = true;
              picker.setCursor(key);
            }}
            className={cx(itemBase, "group/row shrink-0 pe-2")}
            onClick={() => picker.pick(row)}
          >
            <ProviderMark mark={row.group.mark} className="size-icon-md" />
            <span className="flex min-w-0 flex-col py-1 wrap-break-word">
              <span>{needle ? <MatchedText text={row.model.name} query={needle} hit="font-semibold text-foreground" /> : row.model.name}</span>
              {mixed && providerNames && <span className="text-xs text-muted-foreground">{row.group.label}</span>}
            </span>
            {used && <Check aria-label={MODEL_WORDS.inUse} className="size-icon-sm text-foreground" />}
            {row.model.legacy && mixed && <span className="text-xs text-placeholder">{MODEL_WORDS.older}</span>}
            <RowAction
              aria-label={starred ? MODEL_WORDS.unstar : MODEL_WORDS.star}
              aria-pressed={starred}
              className={cx("ms-auto", !starred && "opacity-0 group-hover/row:opacity-100 group-data-highlighted/row:opacity-100")}
              onClick={(event) => (event.stopPropagation(), star(key))}
            >
              {starred ? <StarFilled className={STAR_ON} /> : <Star />}
            </RowAction>
            {index < 9 && <Kbd className="shrink-0">{JUMP.replace("1–9", `${index + 1}`)}</Kbd>}
          </div>
        );
      })}
      {picker.hidden > 0 && (
        <button type="button" aria-expanded={picker.older} onClick={() => picker.setOlder(!picker.older)} className={cx(itemBase, "shrink-0 pe-2 text-start text-muted-foreground hover:bg-fill focus-visible:focus-ring")}>
          <ChevronDown aria-hidden className={cx(picker.older && "rotate-180")} />
          {showOlder(picker.hidden)}
        </button>
      )}
      {!needle && group?.loading && <p role="status" className={note}>Checking models…</p>}
      {!needle && !group?.loading && group?.unavailable && <NotSetUp group={group} onSetUp={onSetUp} />}
      {!needle && group && !group.loading && !group.unavailable && shown.length === 0 && <p className={note}>{MODEL_WORDS.noneListed}</p>}
      {needle && shown.length === 0 && <p className={note}>{noMatch(needle)}</p>}
      {!needle && tab === FAVORITES && shown.length === 0 && <p className={note}>{MODEL_WORDS.noFavorites}</p>}
    </div>
  );
}

const SETUP_BUTTON = "flex h-control-sm shrink-0 cursor-pointer items-center rounded-capsule bg-control px-3 text-label font-medium text-foreground hover:bg-selection focus-visible:focus-ring";

function NotSetUp({ group, onSetUp }: { group: ModelGroup; onSetUp?: (provider: string) => void }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center text-label text-muted-foreground">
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

/** The levels as rows, a check on the one in use and the model's own default named. */
function EffortRows({ picker, row, value }: ColumnsProps & { picker: Picker; row: Row }) {
  const { model } = row;
  const used = picker.inUse(row);
  if (model.efforts.length === 0) return <p className="px-2 py-1.5 text-label text-muted-foreground">{MODEL_WORDS.noEfforts}</p>;
  return (
    <div data-part="effort" role="radiogroup" aria-label="Effort" onKeyDown={picker.columnKeys("ArrowLeft")} className="flex flex-col gap-px">
      {model.efforts.map((level, index) => {
        // No level set runs at the model's default, so that one is checked.
        const on = used && (value.effort ?? model.defaultEffort) === level;
        return (
          <button key={level} type="button" role="radio" data-item="" aria-checked={on} tabIndex={on || (!used && index === 0) ? 0 : -1} onClick={() => picker.pick(row, { effort: level })} className={cx(itemBase, "w-full pe-2 text-start hover:bg-fill focus-visible:bg-fill")}>
            <span className="flex-1 truncate">{effortLabel(level)}</span>
            {on ? <Check aria-hidden className="size-icon-sm text-foreground" /> : level === model.defaultEffort && <span className="text-xs text-placeholder">{MODEL_WORDS.defaultEffort}</span>}
          </button>
        );
      })}
    </div>
  );
}

const RAIL_BUTTON = "relative shrink-0 cursor-pointer rounded-icon-button text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring aria-pressed:text-foreground aria-pressed:bg-selection";

/** The agents as marks, Favorites over them, a short line by the one browsed. */
function Rail({ picker, groups, providerNames }: ColumnsProps & { picker: Picker }) {
  const line = (on: boolean) => on && <span aria-hidden className="absolute -end-1 h-5 w-0.75 rounded-full bg-foreground" />;
  const on = (id: string) => !picker.needle && picker.tab === id;
  const railButton = cx(RAIL_BUTTON, providerNames ? "flex h-9 w-full items-center gap-2 px-2 text-xs" : "grid size-9 place-items-center");
  return (
    <div data-part="agents" role="toolbar" aria-label={providerNames ? "Providers" : "Agents"} aria-orientation="vertical" onKeyDown={picker.columnKeys("ArrowRight")} className={cx("flex shrink-0 flex-col gap-1 overflow-y-auto p-1 hide-scrollbar", providerNames && "w-28")}>
      <Tip tip={MODEL_WORDS.favorites}>
        <button type="button" data-item="" aria-label={MODEL_WORDS.favorites} aria-pressed={on(FAVORITES)} tabIndex={on(FAVORITES) ? 0 : -1} onClick={() => picker.browse(FAVORITES)} className={railButton}>
          <StarFilled aria-hidden className="size-icon-lg" />
          {providerNames && <span className="truncate">{MODEL_WORDS.favorites}</span>}
          {line(on(FAVORITES))}
        </button>
      </Tip>
      <span aria-hidden className="mx-1 h-px shrink-0 bg-divider" />
      {groups.map((group) => (
        <Tip key={group.provider} tip={group.unavailable ? `${group.label}: ${group.unavailable === "install" ? "not installed" : "not signed in"}` : group.label}>
          <button type="button" data-item="" aria-label={group.label} aria-pressed={on(group.provider)} tabIndex={on(group.provider) ? 0 : -1} onClick={() => picker.browse(group.provider)} className={railButton}>
            <ProviderMark mark={group.mark} className={cx("size-icon-lg", group.unavailable && "opacity-picker-dim")} />
            {providerNames && <span className="truncate">{group.short ?? group.label}</span>}
            {line(on(group.provider))}
          </button>
        </Tip>
      ))}
    </div>
  );
}

/** The agents' rail, the search and models, and the effort levels of the row in hand. */
function Columns({ picker, ...props }: ColumnsProps & { picker: Picker }) {
  // One fixed height, whatever the list: a long one scrolls, so the menu never jumps between agents or while typing.
  return (
    <div className="flex h-80">
      <Rail picker={picker} {...props} />
      <div className="flex min-w-0 flex-1 flex-col border-s border-divider">
        <Search picker={picker} className="mx-3 h-10 border-b border-divider" />
        {props.providerNames && (
          <div className="mx-3 flex min-h-10 shrink-0 items-center justify-between gap-2 border-b border-divider">
            {/* The chat's login follows its agent on the same line, half hidden [D133]. */}
            <span className="flex min-w-0 items-baseline gap-1">
              <span className="shrink-0 truncate text-label font-medium">{picker.needle ? "All providers" : picker.group?.label ?? MODEL_WORDS.favorites}</span>
              {!picker.needle && props.login && props.login.provider === picker.group?.provider && (
                <span title={props.login.name} className="min-w-0 truncate text-xs text-muted-foreground">
                  · {props.login.name}
                </span>
              )}
            </span>
            {!picker.needle && picker.group && props.accountPicker?.(picker.group, picker.root)}
          </div>
        )}
        <Models picker={picker} {...props} />
      </div>
      {props.efforts !== false && (
        <div className="flex w-36 shrink-0 flex-col border-s border-divider">
          <div className="mx-3 flex h-10 shrink-0 items-center border-b border-divider text-label text-muted-foreground">{MODEL_WORDS.effort}</div>
          {picker.inHand && (
            <>
              <div className="px-3 pt-2 text-xs text-placeholder">{picker.inHand.model.name}</div>
              <div className="min-h-0 flex-1 overflow-y-auto p-1 scroll-edge-fade edge-fade-group">
                <EffortRows picker={picker} row={picker.inHand} {...props} />
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Fast as one icon button, lit while on; greyed for a model without a fast tier. */
function FastToggle({ picker, value, row }: ColumnsProps & { picker: Picker; row: Row }) {
  const on = Boolean(value.fast && row.model.fast && picker.inUse(row));
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={!row.model.fast}
      title={row.model.fast ?? noFast(row.model.name)}
      onClick={() => picker.pick(row, { fast: !on }, true)}
      className="flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-capsule px-2 text-xs text-muted-foreground hover:bg-fill hover:text-foreground disabled:cursor-default disabled:text-placeholder disabled:hover:bg-transparent aria-pressed:bg-selection aria-pressed:text-foreground"
    >
      <Bolt aria-hidden className={cx("size-icon-xs", on && "text-glyph-5")} />
      {MODEL_WORDS.fast}
    </button>
  );
}

/** What each account of the agent browsed has used; shares `useAccounts()` directly so Picker, Sidebar and Providers always agree with zero extra CLI calls. */
function Usage({ picker, className }: { picker: Picker; className: string }) {
  const accounts = useAccounts().agents;
  const group = (!picker.needle && picker.group) || picker.inHand?.group;
  if (!group) return <div className={className} />;
  const found = accounts?.find((each) => each.name === group.provider);
  const fromAccounts: Quota[] | null = found?.accounts
    ? visibleAccounts(found)
        .filter((account) => account.check.signed_in === true)
        .map((account) => ({
          account: account.id,
          name: accountName(account),
          limits: account.usage ?? account.check.usage ?? [],
        }))
    : found?.usage?.length
      ? [{ account: "", name: found.label, limits: found.usage }]
      : null;
  const quota = fromAccounts && fromAccounts.length ? fromAccounts : group.usage;
  return <div className={className}>{quota?.length ? quota.map((account) => <QuotaUsed key={account.account} account={account} />) : <span className="text-xs text-muted-foreground">{group.label} reports no limits</span>}</div>;
}

/**
 * The model picker's menu [D84, D89, D91], the mockup's "In the footer" (B, round 2) at one fixed height, with the
 * "One strip" footer: the agents' rail with Favorites on top, opening on the chat's agent [D134]; one search over every
 * agent's models; the effort levels of the highlighted row, else of the model in use; and one line under them with
 * what each account has left and Fast. A pick, of a model or a level,
 * closes it; Fast keeps it open, and is the model in use's, as the pointer crosses other rows on its way down. An agent
 * not installed or not signed in is dimmed, with Set up in place of its models. Another agent's model asks "Switch to
 * X?" first. Without `efforts`, two columns.
 */
export function ModelColumns(props: ColumnsProps) {
  const picker = useColumns(props);
  const { groups, onChange, close, efforts = true } = props;
  return (
    <div ref={picker.root} data-slot="model-picker" className={cx("flex max-w-available flex-col rounded-surface", !props.accountPicker && "overflow-hidden", efforts ? "w-132" : "w-96")}>
      <Columns picker={picker} {...props} />
      {/* One line; accounts that don't fit wrap to a second rather than hide. */}
      <div className="flex min-h-8 items-center gap-3 rounded-b-surface border-t border-divider bg-fill-faint py-1 ps-3 pe-1">
        <Usage picker={picker} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4" />
        {efforts && picker.used && (!props.providerNames || !picker.group || picker.group.provider === picker.used.group.provider) && <FastToggle picker={picker} row={picker.used} {...props} />}
      </div>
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
