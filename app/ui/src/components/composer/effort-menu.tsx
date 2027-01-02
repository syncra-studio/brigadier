import { Menu } from "@base-ui/react/menu";
import type { ReactElement, RefObject } from "react";

import { Bolt, Check } from "../../icons";
import { cx } from "../cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger, itemBase } from "../menu";
import { Switch } from "../switch";
import { ComposerPill } from "./composer";

import type { ModelChoice, ModelGroup } from "../../../../shared/session/model";
import { effortFor, effortLabel, MODEL_WORDS } from "../../../../shared/session/composer";

/** A level as rising bars, lit up to `at` of `count`: how hard the model thinks, at a glance. */
export function EffortBars({ at, count }: { at: number; count: number }) {
  const width = Math.max(count * 4 - 2, 19);
  return (
    <svg aria-hidden width={width} height={11} viewBox={`0 0 ${width} 11`} className="size-auto! shrink-0">
      {Array.from({ length: count }, (_, index) => {
        const height = 3 + (8 * (index + 1)) / count;
        return <rect key={index} x={index * 4} y={11 - height} width={2} height={height} rx={1} className={index <= at ? "fill-foreground" : "fill-fill-active"} />;
      })}
    </svg>
  );
}

/**
 * The effort's own small menu, beside the model in the composer line or at the model picker's foot: exactly the levels
 * the model in use has, a check on the one it runs at (its default while none is set), and Fast where it has a fast
 * tier. A level closes it; Fast stays. Nothing shows for a model with neither.
 */
export function EffortMenu({ groups, value, onChange, disabled, container, trigger }: {
  groups: ModelGroup[];
  value: ModelChoice;
  onChange: (choice: ModelChoice) => void;
  disabled?: boolean;
  /** Where it opens: inside the model picker, so a click in it isn't outside the picker. */
  container?: RefObject<HTMLElement | null>;
  /** Its trigger; the composer's pill by default. */
  trigger?: ReactElement;
}) {
  const model = groups.find((group) => group.provider === value.provider)?.models.find((each) => each.id === value.model);
  if (!model || (model.efforts.length === 0 && !model.fast)) return null;
  const level = value.effort ?? model.defaultEffort ?? model.efforts[0] ?? null;
  const at = level ? model.efforts.indexOf(level) : -1;
  const fast = value.fast === true && Boolean(model.fast);
  const word = level ? effortLabel(level) : MODEL_WORDS.fast;
  const { fast: _, ...rest } = value;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        disabled={disabled}
        render={trigger ?? <ComposerPill aria-label={`${MODEL_WORDS.effort}: ${word}${fast && level ? `, ${MODEL_WORDS.fast}` : ""}`} data-slot="effort-trigger" />}
      >
        {at >= 0 ? <EffortBars at={at} count={model.efforts.length} /> : <Bolt aria-hidden className={cx(fast && "text-glyph-5")} />}
        <span className="truncate @max-card-narrow/composer:hidden">{word}</span>
        {fast && at >= 0 && <Bolt aria-hidden className="size-icon-xs! text-glyph-5" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="end" container={container} data-slot="effort-menu" className="w-49 p-1.5">
        {model.efforts.length > 0 && (
          <>
            <DropdownMenuLabel variant="heading" className="truncate pt-1 pb-1 text-xs! font-medium text-placeholder">{effortFor(model.name)}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={level} onValueChange={(next: string) => onChange({ ...value, effort: next })}>
              {model.efforts.map((each, index) => (
                <DropdownMenuRadioItem key={each} value={each} indicator={<Check className="size-icon-sm" />}>
                  <EffortBars at={index} count={model.efforts.length} />
                  <span className="flex-1 truncate">{effortLabel(each)}</span>
                  {each === model.defaultEffort && each !== level && <span className="text-xs text-placeholder">{MODEL_WORDS.defaultEffort}</span>}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        )}
        {model.fast && (
          <>
            {model.efforts.length > 0 && <DropdownMenuSeparator />}
            <Menu.CheckboxItem checked={fast} closeOnClick={false} onCheckedChange={(on) => onChange(on ? { ...rest, fast: true } : rest)} title={model.fast} className={cx(itemBase, "pe-2")}>
              <span className="flex w-4.75 justify-center">
                <Bolt aria-hidden className="text-glyph-5" />
              </span>
              <span className="flex-1">{MODEL_WORDS.fast}</span>
              <Switch checked={fast} tabIndex={-1} aria-hidden nativeButton={false} render={<span />} className="pointer-events-none" />
            </Menu.CheckboxItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
