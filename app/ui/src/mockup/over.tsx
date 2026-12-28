// What floats over the Mockups tab's designs: its rounds to switch between, and what the chat's strip has for one played.
import type { MouseEvent } from "react";

import { type Board, type BoardFrame, designOf, roundsOf } from "../../../shared/mockup";
import { hasLook, isDone, roundDesigns, stillOf } from "../../../shared/rounds";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "../components/menu";
import { Segmented } from "../components/segmented";
import { ChevronDown, ChevronLeft, ChevronRight, Comment, Grid, SidebarSpinner } from "../icons";
import { CopyDesign } from "./controls";

/** Drawn before a design had a page of its own: its address was a server's, long gone. */
export const old = (design: { url: string }) => /^https?:/i.test(design.url);
/** Whether there's anything to see of it: its page, or its picture. */
export const canSee = (frame: BoardFrame) => hasLook(frame) && ((!!frame.url && !old(frame)) || !!frame.shot);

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

/** On the chat's strip while a design is played: back to all of them, the ones beside it in its round, which one it is, and what to do with it. */
export function PlayTools({ board, frame, comment, onPlay, onTurn, onClose }: { board: Board; frame: BoardFrame; comment: CommentToolProps; onPlay: (frame: BoardFrame, round: number) => void; /** Undefined with nothing to turn to. */ onTurn?: (by: 1 | -1) => void; onClose: () => void }) {
  const rounds = roundsOf(board)
    .toReversed()
    .map((each) => ({ round: each, frames: roundDesigns(board, each).flatMap((design) => (isDone(design) && canSee(design.frame) ? [design.frame] : [])) }))
    .filter(({ frames }) => frames.length > 0);
  const turn = (id: string) => {
    const to = rounds.find(({ frames }) => frames.some((each) => each.id === id));
    if (to) onPlay(to.frames.find((each) => each.id === id)!, to.round);
  };
  return (
    <>
      <TooltipIconButton tooltip="All designs" shortcut="Esc" side="top" size="icon-round" className="size-7!" onMouseDown={keepFocus} onClick={onClose}><Grid /></TooltipIconButton>
      {/* Before the name, so they stay under the pointer whatever its length. */}
      {onTurn && (
        <span className="minichat-wide flex">
          <TooltipIconButton tooltip="Previous design" shortcut="←" side="top" size="icon-round" className="size-7!" onMouseDown={keepFocus} onClick={() => onTurn(-1)}><ChevronLeft /></TooltipIconButton>
          <TooltipIconButton tooltip="Next design" shortcut="→" side="top" size="icon-round" className="size-7!" onMouseDown={keepFocus} onClick={() => onTurn(1)}><ChevronRight /></TooltipIconButton>
        </span>
      )}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger render={<Button variant="ghost" size="xs" className="max-w-44 min-w-0 rounded-capsule text-sm! font-medium" />}>
          <span className="min-w-0 truncate">{frame.name}</span>
          <ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" sideOffset={14} align="start" className="w-64">
          <DropdownMenuRadioGroup value={frame.id} onValueChange={turn}>
            {rounds.map((each) => (
              <div key={each.round} role="group" aria-label={`Round ${each.round}`}>
                {rounds.length > 1 && <DropdownMenuLabel variant="heading">Round {each.round}</DropdownMenuLabel>}
                {each.frames.map((one) => (
                  <DropdownMenuRadioItem key={one.id} className="py-1.5" value={one.id}>
                    <span className="flex min-w-0 items-center gap-2.5">
                      <span className="h-7 w-11 shrink-0 overflow-clip rounded-sm bg-fill">{stillOf(one) && <img src={stillOf(one)} alt="" className="size-full object-cover object-top" />}</span>
                      <span className="min-w-0 truncate">{one.name}</span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </div>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="minichat-wide flex"><CopyDesign shot={designOf(frame).shot} /></span>
      <span className="minichat-comment flex"><CommentTool {...comment} /></span>
    </>
  );
}

/** Why a design takes no comments. */
export const NOT_YET = "You can comment once it’s finished";
type CommentToolProps = { on: boolean; /** Whether there is a finished design to comment on. */ finished: boolean; offline: boolean; onClick: () => void };
export const CommentTool = ({ on, finished, offline, onClick }: CommentToolProps) => (
  <button type="button" aria-label="Comment" aria-pressed={on} title={finished ? "Comment  C" : NOT_YET} disabled={!finished || offline} onMouseDown={keepFocus} onClick={onClick} className={cx("tool-btn cursor-pointer focus-visible:focus-ring disabled:cursor-default disabled:opacity-disabled", on && "tool-on")}><Comment /></button>
);
