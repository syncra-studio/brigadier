import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";

import { maskEmails } from "../../../shared/accounts";
import type { Entry, NowEntry } from "../../../shared/routing";
import { effortFor, effortLabel, MODEL_WORDS } from "../../../shared/session/composer";
import { tone } from "../accounts/usage";
import { Button } from "../components/button";
import { EffortBars } from "../components/composer/effort-menu";
import { named } from "../components/composer/model-keys";
import { type Model, type ModelChoice, type ModelGroup, ModelPicker, ProviderMark } from "../components/composer/model-picker";
import { cx } from "../components/cx";
import { grab } from "../components/grab";
import { TooltipIconButton } from "../components/icon-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/menu";
import { SelectTrigger } from "../components/select";
import { StateDot } from "../components/state-dot";
import { UsageBar } from "../components/usage-bar";
import { Check, ChevronDown, Plus, Sparkle, X } from "../icons";
import { DragDots } from "../icons/note";
import { openSettingsRoute } from "./shell";

/** Add model's picker before its pick: nothing checked. */
const NOTHING: ModelChoice = { provider: "", model: "", effort: null };
const AUTO_VALUE = "__auto__";

const keyOf = (entry: Entry) => `${entry.agent}/${entry.model}`;

/** Filters `groups` to hide models already taken by other rows in this job, preventing silent duplicate drops. */
function availableFor(groups: ModelGroup[], order: Entry[], keep?: Entry): ModelGroup[] {
  const taken = new Set(order.filter((each) => each !== keep).map(keyOf));
  return groups
    .map((group) => (group.unavailable ? group : { ...group, models: group.models.filter((model) => !taken.has(`${group.provider}/${model.id}`)) }))
    .filter((group) => group.unavailable || group.models.length > 0);
}

/** Looks up the catalog `Model` for an entry. */
function findModel(groups: ModelGroup[], entry: Entry): Model | undefined {
  return groups.find((group) => group.provider === entry.agent)?.models.find((model) => model.id === entry.model);
}

/**
 * Ranked model chain for one job: drag-and-drop (or ↑/↓ on handle), separate 1-click Model and Effort pills
 * (`Auto` by default so the lead picks per task, or any of that model's actual efforts), live UsageBar quota,
 * and `+ Add model`.
 */
export function OrderList({
  title,
  order,
  minEntries = 0,
  emptyHint,
  showEffortHint = false,
  states,
  groups,
  onSave,
}: {
  title: string;
  order: Entry[];
  minEntries?: number;
  emptyHint?: string;
  showEffortHint?: boolean;
  states?: Readonly<Record<string, NowEntry>>;
  groups: ModelGroup[];
  onSave: (order: Entry[]) => void;
}) {
  const openProvider = (provider: string) => openSettingsRoute(`providers/${encodeURIComponent(provider)}`);
  const move = (id: string, to: number) => {
    const from = order.findIndex((entry) => keyOf(entry) === id);
    if (from < 0 || from === to) return;
    const rest = [...order];
    const [moved] = rest.splice(from, 1);
    if (!moved) return;
    rest.splice(to, 0, moved);
    onSave(rest);
  };
  const addGroups = availableFor(groups, order);
  const canAdd = addGroups.some((group) => !group.unavailable && group.models.length > 0);
  const add = (choice: ModelChoice) => {
    // New models always start on Auto (`effort: null`) so the user never has to pick an effort up front.
    const next: Entry = { agent: choice.provider, model: choice.model, effort: null };
    if (order.some((entry) => keyOf(entry) === keyOf(next))) return;
    onSave([...order, next]);
  };
  const anyEffortCapable = showEffortHint && order.some((entry) => (findModel(groups, entry)?.efforts.length ?? 0) > 0);
  return (
    <div data-slot="my-order" className="flex flex-col gap-1">
      <DragDropProvider
        onDragStart={() => grab(true)}
        onDragEnd={({ operation, canceled }) => {
          grab(false);
          const { source } = operation;
          if (!canceled && isSortable(source) && source.index !== source.initialIndex) move(String(source.id), source.index);
        }}
      >
        <ol aria-label={`Model order for ${title}`} className="flex flex-col">
          {order.map((entry, index) => (
            <OrderPlace
              key={keyOf(entry)}
              id={keyOf(entry)}
              entry={entry}
              state={states?.[keyOf(entry)]}
              index={index}
              count={order.length}
              groups={groups}
              pickGroups={availableFor(groups, order, entry)}
              onSetUp={openProvider}
              onMove={(to) => move(keyOf(entry), to)}
              onChange={(next) => {
                if (order.some((other) => other !== entry && keyOf(other) === keyOf(next))) return;
                onSave(order.map((other) => (other === entry ? next : other)));
              }}
              onRemove={order.length > minEntries ? () => onSave(order.filter((other) => other !== entry)) : undefined}
            />
          ))}
        </ol>
      </DragDropProvider>
      {order.length === 0 && emptyHint && <p className="px-2 py-1.5 text-xs text-quiet-foreground">{emptyHint}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 pt-0.5">
        {canAdd ? (
          <ModelPicker
            groups={addGroups}
            value={NOTHING}
            efforts={false}
            asksSwitch={false}
            onSetUp={openProvider}
            onChange={add}
            trigger={(props) => (
              <Button {...props} variant="link-blue" size="inline" className="h-8 w-fit gap-1.5 px-1.5 text-xs font-medium">
                <Plus aria-hidden className="size-3.5" />
                Add model
              </Button>
            )}
          />
        ) : (
          <span className="px-1.5 py-1 text-xs text-quiet-foreground">
            {groups.length === 0 ? emptyHint ?? "No available models." : "All available models are listed."}
          </span>
        )}
        {anyEffortCapable && <span className="text-2xs text-faint-foreground">Auto lets the lead pick effort · click effort to pin</span>}
      </div>
    </div>
  );
}

/** One ranked model row: drag handle + index, Model pill, optional Effort pill, live quota meter, and Remove. */
function OrderPlace({
  id,
  entry,
  state,
  index,
  count,
  groups,
  pickGroups,
  onSetUp,
  onMove,
  onChange,
  onRemove,
}: {
  id: string;
  entry: Entry;
  state?: NowEntry;
  index: number;
  count: number;
  groups: ModelGroup[];
  pickGroups: ModelGroup[];
  onSetUp: (provider: string) => void;
  onMove: (to: number) => void;
  onChange: (next: Entry) => void;
  onRemove?: () => void;
}) {
  const { ref, handleRef, isDragging } = useSortable({ id, index, disabled: count < 2 });
  const name = named(groups, entry.agent, entry.model);
  const group = groups.find((each) => each.provider === entry.agent);
  const model = group?.models.find((each) => each.id === entry.model);
  return (
    <li
      ref={ref}
      data-slot="ranked-place"
      className={cx("flex h-11 items-center gap-2.5 rounded-row px-2 transition-colors hover:bg-fill-faint", isDragging && "bg-fill-hover")}
    >
      <button
        ref={handleRef}
        type="button"
        aria-label={`Move ${name} (${index + 1} of ${count}); drag, or press up and down`}
        title="Drag to reorder, or focus and press ↑ ↓"
        disabled={count < 2}
        onKeyDown={(event) => {
          const to = index + (event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0);
          if (isDragging || to === index || to < 0 || to >= count) return;
          event.preventDefault();
          onMove(to);
          const grip = event.currentTarget;
          requestAnimationFrame(() => grip.focus());
        }}
        className="flex h-full shrink-0 cursor-grab touch-none items-center gap-2 text-muted-foreground active:cursor-grabbing disabled:cursor-default disabled:opacity-disabled focus-visible:focus-ring"
      >
        <DragDots className="h-3.5 w-2.5" />
        <span className="w-3 font-mono text-xs tabular-nums">{index + 1}</span>
      </button>
      <div className={cx("flex min-w-0 items-center gap-2", state?.off && "opacity-disabled")}>
        <ModelPicker
          groups={pickGroups}
          value={{ provider: entry.agent, model: entry.model, effort: null }}
          efforts={false}
          asksSwitch={false}
          onSetUp={onSetUp}
          onChange={(choice) => {
            const nextModel = findModel(groups, { agent: choice.provider, model: choice.model, effort: null });
            const keptEffort = entry.effort && nextModel?.efforts.includes(entry.effort) ? entry.effort : null;
            onChange({ agent: choice.provider, model: choice.model, effort: keptEffort });
          }}
          trigger={(props) => (
            <SelectTrigger
              {...props}
              label={`${name}: model`}
              data-slot="order-place-model"
              icon={<ProviderMark mark={group?.mark ?? null} className="size-3.5" />}
              className="w-auto max-w-60"
            >
              {name}
            </SelectTrigger>
          )}
        />
        {model && model.efforts.length > 0 && (
          <RoutingEffortMenu
            model={model}
            value={entry.effort}
            onChange={(effort) => onChange({ ...entry, effort })}
          />
        )}
      </div>
      <EntryQuota state={state} />
      <TooltipIconButton
        tooltip={onRemove ? "Remove" : "A job needs at least one model"}
        aria-label={`Remove ${name}`}
        disabled={!onRemove}
        onClick={onRemove}
        className="shrink-0 text-muted-foreground"
      >
        <X />
      </TooltipIconButton>
    </li>
  );
}

/** 1-click effort selector for a routing entry: `Auto` (lead picks per task) + that model's actual effort levels. */
function RoutingEffortMenu({
  model,
  value,
  onChange,
}: {
  model: Model;
  value: string | null;
  onChange: (effort: string | null) => void;
}) {
  const pinned = value !== null;
  const at = pinned ? model.efforts.indexOf(value) : -1;
  const label = pinned ? effortLabel(value) : "Auto";
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        data-slot="order-place-effort"
        aria-label={`${model.name} effort: ${label}`}
        title={pinned ? `Pinned to ${label} in Routing` : "Auto: lead chooses effort per task"}
        className={cx(
          "inline-flex h-control-sm shrink-0 cursor-pointer items-center gap-1.5 rounded-capsule px-2.5 text-xs font-medium transition-colors focus-visible:focus-ring",
          pinned ? "bg-picked-row text-link hover:bg-picked" : "bg-fill-subtle text-muted-foreground hover:bg-fill-hover hover:text-foreground",
        )}
      >
        {pinned && at >= 0 ? <EffortBars at={at} count={model.efforts.length} /> : <Sparkle aria-hidden className="size-3 shrink-0" />}
        <span>{label}</span>
        <ChevronDown aria-hidden className="size-3 shrink-0 opacity-disabled" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="start" data-slot="routing-effort-menu" className="w-54 p-1.5">
        <DropdownMenuLabel variant="heading" className="truncate pt-1 pb-1 text-xs font-medium text-placeholder">
          {effortFor(model.name)}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value ?? AUTO_VALUE} onValueChange={(next: string) => onChange(next === AUTO_VALUE ? null : next)}>
          <DropdownMenuRadioItem value={AUTO_VALUE} indicator={<Check className="size-icon-sm" />}>
            <Sparkle aria-hidden className="size-3.5 shrink-0 text-link" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-medium">Auto</span>
              <span className="truncate text-2xs text-quiet-foreground">Lead picks per task</span>
            </span>
          </DropdownMenuRadioItem>
          <DropdownMenuSeparator />
          {model.efforts.map((each, index) => (
            <DropdownMenuRadioItem key={each} value={each} indicator={<Check className="size-icon-sm" />}>
              <EffortBars at={index} count={model.efforts.length} />
              <span className="flex-1 truncate">{effortLabel(each)}</span>
              {each === model.defaultEffort && each !== value && <span className="text-xs text-placeholder">{MODEL_WORDS.defaultEffort}</span>}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Right-aligned live quota meter or availability note for one entry, using the same UsageBar tones as Providers. */
function EntryQuota({ state }: { state?: NowEntry }) {
  if (!state) return <span className="ms-auto" />;
  if (state.off) {
    return (
      <span className="ms-auto flex min-w-0 shrink-0 items-center gap-1.5 text-xs tabular-nums" title={state.text ? maskEmails(state.text) : undefined}>
        <StateDot tone={state.full ? "needs" : "off"} />
        <span className={cx("truncate", state.full ? "text-warning" : "text-muted-foreground")}>{maskEmails(state.text ?? "Unavailable")}</span>
      </span>
    );
  }
  if (typeof state.used === "number") {
    const { text, fill } = tone(state.used);
    const account = state.account ? maskEmails(state.account) : null;
    const tip = state.text ? maskEmails(state.text) : `${state.used}% used`;
    return (
      <span className="ms-auto flex shrink-0 items-center gap-2 text-xs tabular-nums" title={tip}>
        <UsageBar value={state.used} fill={fill} label={state.window ?? "Usage"} className="w-10" />
        <span className={cx("font-medium", text)}>{state.used}%</span>
        {account && <span className="max-w-32 truncate text-muted-foreground">· {account}</span>}
      </span>
    );
  }
  if (!state.text) return <span className="ms-auto" />;
  return <span className="ms-auto max-w-44 truncate text-xs text-muted-foreground tabular-nums">{maskEmails(state.text)}</span>;
}
