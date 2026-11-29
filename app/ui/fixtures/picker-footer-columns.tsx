// FIXTURE ONLY: a copy of components/composer/model-columns.tsx for the picker-footer mockup; no real screen uses it.
import { type KeyboardEvent, type ReactElement, type ReactNode, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";

import { Bolt, Check, ChevronDown, MagnifyingGlassSmSearch, Star, StarFilled } from "../src/icons";
import { keysOf, matches } from "../src/shortcuts";
import { cx } from "../src/components/cx";
import { Kbd } from "../src/components/kbd";
import { itemBase } from "../src/components/menu";
import { RowAction } from "../src/components/row-action";
import { Switch } from "../src/components/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "../src/components/tooltip";
import { fuzzyMatch, MatchedText } from "../src/components/composer/menus";
import { effortLabel, type Model, type ModelGroup, type PickerProps, ProviderMark } from "../src/components/composer/model-picker";
import { effortOf, favorites, isOld as old, star } from "../../shared/session/model";
import { MODEL_WORDS, noFast, noMatch, notSetUp, showOlder } from "../../shared/session/composer";
import { countdown, tightest } from "../src/accounts/usage";
import type { Limit } from "../src/accounts/api";
import { UsageBar } from "../src/components/usage-bar";
import type { Quota } from "../src/components/composer/quota-lines";

type Row = { group: ModelGroup; model: Model };
const keyOf = ({ group, model }: Row) => `${group.provider}/${model.id}`;
const FAVORITES = "favorites";

export type ColumnsProps = PickerProps & { close: () => void };

/** The menu's state: the agent browsed, the search, the row under the keyboard, picks. */
function useColumns({ groups, value, onChange, close, asksSwitch = true }: ColumnsProps) {
  const stars = useSyncExternalStore(favorites.subscribe, favorites.get);
  const all: Row[] = groups.flatMap((each) => (each.unavailable ? [] : each.models.map((model) => ({ group: each, model }))));
  const inUseKey = `${value.provider}/${value.model}`;
  // A value no agent lists (Add model's nothing yet) browses the first agent.
  const [tab, setTab] = useState(() => (all.some((row) => stars.includes(keyOf(row))) ? FAVORITES : (groups.find((each) => each.provider === value.provider) ?? groups[0])?.provider));
  const [query, setQuery] = useState("");
  const [older, setOlder] = useState(false);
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
  const shown = older ? rows : rows.filter((row) => !isOld(row));
  const found = shown.findIndex((row) => keyOf(row) === cursor);
  const at = found < 0 && needle ? 0 : found;
  const used = all.find((row) => keyOf(row) === inUseKey) ?? null;

  /** The row the third column is about: the highlighted one, else the model in use. */
  const inHand = shown[at] ?? used;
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
function Models({ picker, onSetUp }: ColumnsProps & { picker: Picker }) {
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
            <span className="min-w-0 py-1 wrap-break-word">{needle ? <MatchedText text={row.model.name} query={needle} hit="font-semibold text-foreground" /> : row.model.name}</span>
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
        <button type="button" onClick={() => picker.setOlder(!picker.older)} className={cx(itemBase, "shrink-0 pe-2 text-start text-muted-foreground hover:bg-fill focus-visible:focus-ring")}>
          <ChevronDown aria-hidden className={cx(picker.older && "rotate-180")} />
          {showOlder(picker.older, picker.hidden)}
        </button>
      )}
      {!needle && group?.unavailable && <NotSetUp group={group} onSetUp={onSetUp} />}
      {!needle && group && !group.unavailable && shown.length === 0 && <p className={note}>{MODEL_WORDS.noneListed}</p>}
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
        const on = used && value.effort === level;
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

const RAIL_BUTTON = "relative grid size-9 shrink-0 cursor-pointer place-items-center rounded-icon-button text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring aria-pressed:text-foreground aria-pressed:bg-selection";

/** The agents as marks, Favorites over them, a short line by the one browsed. */
function Rail({ picker, groups }: ColumnsProps & { picker: Picker }) {
  const line = (on: boolean) => on && <span aria-hidden className="absolute -end-1 h-5 w-0.75 rounded-full bg-foreground" />;
  const on = (id: string) => !picker.needle && picker.tab === id;
  return (
    <div data-part="agents" role="toolbar" aria-label="Agents" aria-orientation="vertical" onKeyDown={picker.columnKeys("ArrowRight")} className="flex shrink-0 flex-col gap-1 overflow-y-auto p-1 hide-scrollbar">
      <Tip tip={MODEL_WORDS.favorites}>
        <button type="button" data-item="" aria-label={MODEL_WORDS.favorites} aria-pressed={on(FAVORITES)} tabIndex={on(FAVORITES) ? 0 : -1} onClick={() => picker.browse(FAVORITES)} className={RAIL_BUTTON}>
          <StarFilled aria-hidden className="size-icon-lg" />
          {line(on(FAVORITES))}
        </button>
      </Tip>
      <span aria-hidden className="mx-1 h-px shrink-0 bg-divider" />
      {groups.map((group) => (
        <Tip key={group.provider} tip={group.unavailable ? `${group.label}: ${group.unavailable === "install" ? "not installed" : "not signed in"}` : group.label}>
          <button type="button" data-item="" aria-label={group.label} aria-pressed={on(group.provider)} tabIndex={on(group.provider) ? 0 : -1} onClick={() => picker.browse(group.provider)} className={RAIL_BUTTON}>
            <ProviderMark mark={group.mark} className={cx("size-icon-lg", group.unavailable && "opacity-picker-dim")} />
            {line(on(group.provider))}
          </button>
        </Tip>
      ))}
    </div>
  );
}

export type Variant = "A" | "B" | "C";

/** The account's tightest live limit, or why there's none. */
function reading({ name, limits }: Quota, now: number) {
  const over = (limit: Quota["limits"][number]) => limit.resets !== null && limit.resets <= now;
  const top = tightest(limits.filter((limit): limit is Limit => limit.used !== null && !over(limit)));
  if (!top) return { name, none: limits.find(over)?.name ?? "No recent reading" } as const;
  const left = 100 - top.used;
  return { name, window: top.name, left, resets: top.resets === null ? null : countdown(top.resets, now), fill: left < 20 ? "bg-warning" : "bg-foreground" } as const;
}

/** One account, one line: name · window, a short bar, % left, the reset. */
function AccountLine({ account, bar = "w-14", resets = true, window: showWindow = true }: { account: Quota; bar?: string; resets?: boolean; window?: boolean }) {
  const r = reading(account, Date.now());
  if ("none" in r) return <p className="flex h-6 items-center gap-2 text-xs text-muted-foreground"><span className="truncate">{r.name}</span><span className="ms-auto shrink-0 text-placeholder">{r.none}</span></p>;
  return (
    <div className="flex h-6 min-w-0 items-center gap-2 text-xs tabular-nums" title={r.resets ? `${r.name} · ${r.window}, resets in ${r.resets}` : r.window}>
      <span className="min-w-0 truncate text-muted-foreground">{r.name}{showWindow && <span className="text-placeholder"> · {r.window}</span>}</span>
      <UsageBar value={r.left} fill={r.fill} label={`${r.name} left`} className={cx("ms-auto", bar)} />
      <span className="w-8 shrink-0 text-end">{r.left}%</span>
      {resets && <span className="w-11 shrink-0 text-placeholder">{r.resets ?? ""}</span>}
    </div>
  );
}

/** Which accounts the footer is about: the agent browsed, else the row in hand's. */
function useQuota(picker: Picker) {
  const group = (!picker.needle && picker.group) || picker.inHand?.group || null;
  return { group, quota: group?.usage ?? null };
}

/** Fast as one icon button: lit while on. */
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

/** The rail, search and models, and the effort levels: one fixed height, whatever the list. */
function Columns({ picker, variant, ...props }: ColumnsProps & { picker: Picker; variant: Variant }) {
  const { group, quota } = useQuota(picker);
  return (
    <div className="flex h-80">
      <Rail picker={picker} {...props} />
      <div className="flex min-w-0 flex-1 flex-col border-s border-divider">
        <Search picker={picker} className="mx-3 h-10 border-b border-divider" />
        <Models picker={picker} {...props} />
      </div>
      {props.efforts !== false && (
        <div className={cx("flex shrink-0 flex-col border-s border-divider", variant === "C" ? "w-48" : "w-36")}>
          <div className="mx-3 flex h-10 shrink-0 items-center border-b border-divider text-label text-muted-foreground">{MODEL_WORDS.effort}</div>
          {picker.inHand && (
            <>
              <div className="px-3 pt-2 text-xs text-placeholder">{picker.inHand.model.name}</div>
              <div className="min-h-0 flex-1 overflow-y-auto p-1 scroll-edge-fade edge-fade-group">
                <EffortRows picker={picker} row={picker.inHand} {...props} />
              </div>
            </>
          )}
          {variant === "C" && (
            <div className="flex shrink-0 flex-col border-t border-divider px-3 py-1.5">
              {picker.used && <FastSwitch picker={picker} row={picker.used} {...props} className="h-7 gap-2" />}
              <div className="mt-1 flex flex-col border-t border-divider pt-1">
                {quota?.length ? quota.map((account) => <AccountLine key={account.account} account={account} bar="w-8" resets={false} window={false} />) : group && <p className="flex h-6 items-center text-xs text-placeholder">No limits reported</p>}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** A: each account one line, stacked; Fast at the right of the first. */
function FooterA({ picker, ...props }: ColumnsProps & { picker: Picker }) {
  const { group, quota } = useQuota(picker);
  return (
    <div className="flex items-start gap-3 border-t border-divider bg-fill-faint px-3 py-1">
      <div className="flex min-w-0 flex-1 flex-col">
        {quota?.length ? quota.map((account) => <AccountLine key={account.account} account={account} />) : group && <p className="flex h-6 items-center text-xs text-muted-foreground">{group.label} reports no limits</p>}
      </div>
      {props.efforts !== false && picker.used && <div className="border-s border-divider ps-2"><FastToggle picker={picker} row={picker.used} {...props} /></div>}
    </div>
  );
}

/** B: one strip, whatever the accounts: each a name, a short bar and % left; the window and reset on hover. */
function FooterB({ picker, ...props }: ColumnsProps & { picker: Picker }) {
  const { group, quota } = useQuota(picker);
  const now = Date.now();
  return (
    <div className="flex h-8 items-center gap-3 border-t border-divider bg-fill-faint ps-3 pe-1">
      <div className="flex min-w-0 flex-1 items-center gap-4 overflow-hidden">
        {quota?.length
          ? quota.map((account) => {
              const r = reading(account, now);
              return "none" in r ? (
                <span key={account.account} className="shrink-0 text-xs text-placeholder">{r.name} · –</span>
              ) : (
                <span key={account.account} className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums" title={`${r.name} · ${r.window}: ${r.left}% left${r.resets ? `, resets in ${r.resets}` : ""}`}>
                  <span className="max-w-24 truncate text-muted-foreground">{r.name}</span>
                  <UsageBar value={r.left} fill={r.fill} label={`${r.name} left`} className="w-8" />
                  <span>{r.left}%</span>
                </span>
              );
            })
          : group && <span className="text-xs text-muted-foreground">{group.label} reports no limits</span>}
      </div>
      {props.efforts !== false && picker.used && <FastToggle picker={picker} row={picker.used} {...props} />}
    </div>
  );
}

/** The picker in one of the mockup's three footers. */
export function FixtureColumns({ variant, ...props }: ColumnsProps & { variant: Variant }) {
  const picker = useColumns(props);
  const { efforts = true } = props;
  return (
    <div ref={picker.root} data-slot="model-picker" className={cx("flex max-w-available flex-col overflow-hidden rounded-surface", efforts ? (variant === "C" ? "w-144" : "w-132") : "w-96")}>
      <Columns picker={picker} variant={variant} {...props} />
      {variant === "A" && <FooterA picker={picker} {...props} />}
      {variant === "B" && <FooterB picker={picker} {...props} />}
    </div>
  );
}
/** Fast as a switch, greyed for a model without a fast tier. */
function FastSwitch({ picker, value, row, className }: ColumnsProps & { picker: Picker; row: Row; className?: string }) {
  const { model } = row;
  const on = Boolean(value.fast && model.fast && picker.inUse(row));
  return (
    <label title={model.fast ?? noFast(model.name)} className={cx("flex items-center gap-1.5 text-label", model.fast ? "cursor-pointer" : "text-placeholder", className)}>
      <Bolt aria-hidden className={cx("size-icon-sm", on ? "text-glyph-5" : "text-placeholder")} />
      <span className="flex-1">{MODEL_WORDS.fast}</span>
      <Switch aria-label={MODEL_WORDS.fast} checked={on} disabled={!model.fast} onCheckedChange={(fast) => picker.pick(row, { fast }, true)} />
    </label>
  );
}
