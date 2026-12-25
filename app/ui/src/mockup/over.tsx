// What floats over the Mockups tab's designs: its rounds to switch between, and the bar of a design played.
import type { MouseEvent } from "react";

import { Button } from "../components/button";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "../components/menu";
import { Segmented } from "../components/segmented";
import { ChevronDown, ChevronLeft, ChevronRight, SidebarSpinner, X } from "../icons";

/** A click leaves the keyboard where it was, or Space would press the button again. */
export const keepFocus = (event: MouseEvent) => event.preventDefault();

const Drawing = () => <><SidebarSpinner className="size-icon-xs motion-safe:animate-row-spin" /><span className="sr-only">Being drawn</span></>;

/** More of them are a menu. */
const SIDE_BY_SIDE = 4;
/** `drawing`: the round being drawn now. */
export function RoundPicker({ rounds, round, drawing, onChange }: { rounds: readonly number[]; round: number; drawing?: number; onChange: (round: number) => void }) {
  const name = (each: number) => <span className="flex items-center gap-1.5">Round {each}{each === drawing && <Drawing />}</span>;
  if (rounds.length <= SIDE_BY_SIDE)
    return (
      <div onMouseDown={keepFocus} data-rounds="" className="canvas-chrome start-3 top-3 p-1">
        <Segmented label="Round" value={String(round)} options={rounds.map((each) => ({ value: String(each), label: name(each) }))} onChange={(next) => onChange(Number(next))} />
      </div>
    );
  return (
    <div data-rounds="" className="canvas-chrome start-3 top-3 p-1">
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger render={<Button variant="ghost" size="xs" className="rounded-capsule" />}>
          Round {round}
          {drawing && <Drawing />}
          <ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuRadioGroup value={round} onValueChange={onChange}>
            {rounds.map((each) => <DropdownMenuRadioItem key={each} value={each}>{name(each)}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Over a design played. `onStep`: where there are others to turn to. */
export const PlayBar = ({ name, round, onStep, onClose }: { name: string; round?: number; onStep?: (by: 1 | -1) => void; onClose: () => void }) => (
  <div onMouseDown={keepFocus} className="absolute inset-x-0 top-0 z-30 flex h-11 items-center gap-1 border-b border-divider bg-card px-2 text-sm">
    <span title={name} className="min-w-0 truncate ps-2 font-medium">{name}</span>
    {round && <span className="shrink-0 ps-1 text-muted-foreground">Round {round}</span>}
    <span className="flex-1" />
    {onStep && <TooltipIconButton tooltip="Previous design" onClick={() => onStep(-1)}><ChevronLeft /></TooltipIconButton>}
    {onStep && <TooltipIconButton tooltip="Next design" onClick={() => onStep(1)}><ChevronRight /></TooltipIconButton>}
    <TooltipIconButton tooltip="Close" onClick={onClose}><X /></TooltipIconButton>
  </div>
);
