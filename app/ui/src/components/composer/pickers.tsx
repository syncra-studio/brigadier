import { useRef, useState } from "react";

import { Check, ChevronDown, Dock, Folder, Globe, HandRaised, ShieldExclamation, ShieldTerminal, Terminal, Warning } from "../../icons";
import { Button } from "../button";
import { ConfirmForm } from "../confirm-dialog";
import { cx } from "../cx";
import { Dialog, DialogContent } from "../dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "../menu";
import { SelectTrigger } from "../select";
import { ComposerPill } from "./composer";

import { FULL_ACCESS_WORDS, LEVEL_MENU, LEVEL_WORDS, type PermissionLevel } from "../../../../shared/session/composer";
export type { PermissionLevel } from "../../../../shared/session/composer";

const LEVEL_ICONS = { ask: HandRaised, auto: ShieldTerminal, full: ShieldExclamation };
export const LEVELS = LEVEL_WORDS.map((each) => ({ ...each, Icon: LEVEL_ICONS[each.level] }));

const ALL_LEVELS = LEVELS.map((each) => each.level);

/**
 * The permission pill and menu, opening upward: "How should the agent's actions be approved?", each level with
 * its icon and one line, a check on the one in use, Full access in orange and confirmed before it turns on. In
 * a folder the user doesn't trust it shows Ask, the only level there, and the others can't be picked.
 */
export function PermissionPicker({
  value: chosen,
  onChange,
  levels = ALL_LEVELS,
  untrusted = false,
  select,
  asked = 0,
}: {
  /** Going up opens its menu. */
  asked?: number;
  value: PermissionLevel;
  onChange: (level: PermissionLevel) => void;
  /** The levels the agent has, from its adapter; one it lacks isn't offered. */
  levels?: readonly PermissionLevel[];
  untrusted?: boolean;
  /** Its trigger a bordered select, named this, like the other selects on a Settings page; the composer's pill otherwise. */
  select?: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(asked);
  if (asked !== seen) {
    setSeen(asked);
    setOpen(true);
  }
  const value = untrusted ? "ask" : chosen;
  const { label, Icon } = LEVELS.find((each) => each.level === value)!;
  return (
    <>
      <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
        {select ? (
          <DropdownMenuTrigger
            render={
              <SelectTrigger label={select} data-slot="permission-picker" icon={<Icon className={cx("size-icon-md", value === "full" && "text-full-access")} />}>
                <span className={cx(value === "full" && "text-full-access")}>{label}</span>
              </SelectTrigger>
            }
          />
        ) : (
          <DropdownMenuTrigger
            render={
              <ComposerPill
                aria-label={`Permission level: ${label}`}
                data-slot="permission-picker"
                className="max-w-xs"
              />
            }
          >
            {/* Orange on the parts: the pill's base sets its own text colour. */}
            <Icon className={cx(value === "full" && "text-full-access")} />
            <span className={cx("truncate", value === "full" && "text-full-access")}>{label}</span>
          </DropdownMenuTrigger>
        )}
        {/* Drawn in the page, as the model's and the effort's are: the system's menu has no second line for what a level does. */}
        <DropdownMenuContent native={false} side="bottom" align="start" data-slot="permission-menu" className="max-w-full p-1.5">
          <DropdownMenuLabel variant="heading" className="pt-1 pb-1 text-xs! font-medium text-placeholder">{LEVEL_MENU.question}</DropdownMenuLabel>
          {untrusted && (
            // As wide as the menu, never widening it.
            <p className="w-0 min-w-full px-2 pb-1.5 text-xs text-muted-foreground">{LEVEL_MENU.untrusted}</p>
          )}
          <DropdownMenuRadioGroup
            value={value}
            onValueChange={(next: PermissionLevel) => {
              if (next === "full" && value !== "full") setConfirming(true);
              else onChange(next);
            }}
          >
            {LEVELS.filter((each) => levels.includes(each.level)).map(({ level, label: name, detail, Icon: LevelIcon }) => {
              const orange = level === "full";
              return (
                <DropdownMenuRadioItem
                  key={level}
                  value={level}
                  disabled={untrusted && level !== "ask"}
                  indicator={<Check className="size-icon-sm" />}
                  className={cx("py-1.5", orange && "text-full-access")}
                >
                  {/* The old row's wider gap; the item's own is set in its base. */}
                  <span className="flex min-w-0 items-center gap-3">
                    <LevelIcon className="size-icon-md" />
                    <span className="flex min-w-0 flex-col">
                      <span>{name}</span>
                      <span className={cx("text-xs whitespace-nowrap", orange ? "text-full-access" : "text-muted-foreground")}>{detail}</span>
                    </span>
                  </span>
                </DropdownMenuRadioItem>
              );
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <FullAccessDialog
        open={confirming}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          onChange("full");
        }}
      />
    </>
  );
}

/** What Full access reaches. */
const REACHES = [Folder, Dock, Globe].map((Icon, at) => ({ Icon, label: FULL_ACCESS_WORDS.reaches[at]! }));

/** "Turn on Full access?" in one sentence and what it reaches (D172). Only Confirm changes the level; Cancel takes the focus. */
export function FullAccessDialog({
  open,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent showCloseButton={false} initialFocus={cancel}>
        <ConfirmForm
          title={
            <span className="flex items-center gap-2">
              <Warning className="size-icon-md" />
              {FULL_ACCESS_WORDS.title}
            </span>
          }
          description={FULL_ACCESS_WORDS.body}
          confirm={FULL_ACCESS_WORDS.confirm}
          destructive
          cancelRef={cancel}
          onCancel={onCancel}
          onConfirm={onConfirm}
        >
          <ul className="flex gap-4 text-sm text-muted-foreground">
            {REACHES.map(({ Icon, label }) => (
              <li key={label} className="flex items-center gap-1.5">
                <Icon className="size-icon-sm" />
                {label}
              </li>
            ))}
          </ul>
        </ConfirmForm>
      </DialogContent>
    </Dialog>
  );
}
