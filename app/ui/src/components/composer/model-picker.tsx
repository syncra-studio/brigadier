import { type ComponentProps, type HTMLAttributes, type ReactElement, type ReactNode, type RefObject, useState } from "react";

import { Bolt, Terminal } from "../../icons";
import { cx } from "../cx";
import { Popover, PopoverContent, PopoverTrigger } from "../popover";
import type { PickerUsage } from "../../accounts/usage-menu";
import { ModelColumns } from "./model-columns";
import { named, useClosesOnTyping } from "./model-keys";

import type { ModelChoice, ModelGroup } from "../../../../shared/session/model";
export type { Model, ModelChoice, ModelGroup } from "../../../../shared/session/model";

import { effortLabel, MODEL_WORDS } from "../../../../shared/session/composer";
export { effortLabel } from "../../../../shared/session/composer";

/** An agent's mark, from its adapter (trusted, built in); without one, a terminal. */
export function ProviderMark({ mark, className }: { mark: string | null; className?: string }) {
  if (!mark) return <Terminal aria-hidden className={cx("shrink-0", className)} />;
  // A sized svg: a pill's or row's own `svg:` icon size would otherwise compete with the mark's box.
  const html = mark.replace("<svg", '<svg class="size-full"');
  return <span aria-hidden className={cx("inline-grid shrink-0 place-items-center", className)} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** What a select shows: mark, model, ⚡ while on Fast, effort (muted) [D84, D89]; the composer's pill, mark and model. */
function ModelLabel({ groups, value, efforts = true, mark = "size-icon-md" }: { groups: ModelGroup[]; value: ModelChoice; efforts?: boolean; mark?: string }) {
  const group = groups.find((entry) => entry.provider === value.provider);
  const model = group?.models.find((entry) => entry.id === value.model);
  const word = !efforts ? null : value.effort ? effortLabel(value.effort) : model && model.efforts.length > 0 ? MODEL_WORDS.defaultEffort : null;
  return (
    <span className="flex min-w-0 items-center gap-1">
      <ProviderMark mark={group?.mark ?? null} className={mark} />
      <span className="truncate text-foreground">{value.model ? named(groups, value.provider, value.model) : "Choose model"}</span>
      {efforts && value.fast === true && model?.fast && <Bolt aria-hidden className="size-icon-xs shrink-0 text-glyph-5" />}
      {word && <span className="shrink-0 text-muted-foreground">{word}</span>}
    </span>
  );
}

export type PickerProps = {
  groups: ModelGroup[];
  value: ModelChoice;
  onChange: (choice: ModelChoice) => void;
  /** Installs or signs in the agent; without it, no "Set up" button. */
  onSetUp?: (provider: string) => void;
  /** False before a session exists: another agent is then just a pick, with nothing to hand off. */
  asksSwitch?: boolean;
  /** The chat's own agent: picking back to it cancels a pending agent pick without asking to switch. */
  currentProvider?: string;
  /** False for a setting that takes no effort level or speed: no effort and no Fast. */
  efforts?: boolean;
  /** The effort menu stands beside the trigger (the composer's), so neither the menu nor its trigger shows it. */
  apart?: boolean;
  providerNames?: boolean;
  accountPicker?: (group: ModelGroup, container: RefObject<HTMLDivElement | null>) => ReactNode;
  /** An agent's account and usage, for the foot row that switches it; without it, `accountPicker`'s row, if any. */
  usageFor?: (provider: string) => PickerUsage | undefined;
  /** The account a chat runs on, as its CLI reports it, named in the header over its agent's models, never on the pill [D127, D129]. */
  login?: { provider: string; name: string };
};

/**
 * The model picker, one menu everywhere [D89, D91]: in the menus' material at its `trigger` (the composer's pill, a
 * settings row's select) or its `anchor`, flipping near the window's edge. Esc, a click outside and a pick close it.
 */
export function ModelPicker({
  disabled,
  asked = 0,
  trigger,
  anchor,
  side = "bottom",
  align = "start",
  finalFocus,
  onClose,
  ...columns
}: PickerProps &
  Pick<ComponentProps<typeof PopoverContent>, "side" | "align" | "finalFocus"> & {
    disabled?: boolean;
    /** A count that opens it each time it goes up (Fork's "Fork with another agent", a notice's "Choose another model"). */
    asked?: number;
    /** Its trigger, shown with the model it holds. */
    trigger?: (props: HTMLAttributes<HTMLElement>) => ReactElement;
    /** No trigger: it opens by `asked`, under this element (the fork menu's button), where its menu was [D177]. */
    anchor?: RefObject<Element | null>;
    /** As it closes; `cancelled` when by Escape or Set up. */
    onClose?: (cancelled: boolean) => void;
  }) {
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(asked);
  if (asked !== seen) {
    setSeen(asked);
    if (!disabled) setOpen(true);
  }
  if (open && disabled) setOpen(false);
  const close = (cancelled = false) => {
    setOpen(false);
    onClose?.(cancelled);
  };
  useClosesOnTyping(open, close);
  const { groups, value, efforts = true, apart, onSetUp } = columns;
  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        // The Switch confirm takes the focus without closing it. Cancelled, or the popover takes it as shut and misses the next click outside.
        if (details.reason === "focus-out") return details.cancel();
        if (next) setOpen(true);
        else close(details.reason === "escape-key");
      }}
    >
      {trigger && (
        <PopoverTrigger disabled={disabled} render={trigger}>
          <ModelLabel groups={groups} value={value} efforts={efforts && !apart} mark="size-icon-sm" />
        </PopoverTrigger>
      )}
      <PopoverContent
        side={side}
        align={align}
        anchor={anchor}
        padded={false}
        aria-label={MODEL_WORDS.title}
        data-slot="model-popover"
        initialFocus={() => document.querySelector<HTMLElement>("[data-slot=model-picker] input")}
        finalFocus={finalFocus}
      >
        <ModelColumns
          {...columns}
          close={close}
          onSetUp={
            onSetUp &&
            ((provider) => {
              close(true);
              onSetUp(provider);
            })
          }
        />
      </PopoverContent>
    </Popover>
  );
}
