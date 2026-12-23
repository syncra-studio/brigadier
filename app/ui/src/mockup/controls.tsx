// The row of controls under a set of designs, in the chat and side by side: which one, build it, comment on it, copy it.
import { type ComponentProps, type ReactNode, useEffect, useState } from "react";

import { buildOf, goneWords } from "../../../shared/board";
import type { Board, BoardDesign } from "../../../shared/mockup";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "../components/menu";
import { copyImage } from "../components/image-save";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Comment, Copy } from "../icons";
import { act, seeInApp, stopBuilding } from "./acts";

const Quiet = (props: ComponentProps<typeof TooltipIconButton>) => (
  <TooltipIconButton {...props} side="top" size="icon-round" className="size-7! text-muted-foreground aria-pressed:bg-ring! aria-pressed:text-white! svg:size-icon-md!" />
);

/** Copies a design's whole picture, without its comments. */
export function CopyDesign({ shot }: { shot: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 3000);
    return () => clearTimeout(timer);
  }, [copied]);
  // Copied as it's clicked; one that failed says so itself.
  const copy = () => (setCopied(true), void copyImage(shot).then((done) => done || setCopied(false)));
  return <Quiet tooltip={copied ? "Copied" : "Copy as image"} disabled={!shot} onClick={copy}>{copied ? <Check className="animate-copied-in motion-reduce:animate-none" /> : <Copy />}</Quiet>;
}

/** Whether a card's design is still the newest of its frame: one drawn again since has its own card further down. */
export const isNewest = (board: Board | null, design: BoardDesign) => board?.frames.find((f) => f.id === design.frame)?.url === design.url;

export function BuildButton({ session, board, design, disabled }: { session: string; board: Board | null; design: BoardDesign; disabled: boolean }) {
  const [asked, setAsked] = useState(false);
  // Stop shows once the pointer or the keyboard comes to it, never under the click that chose Build.
  const [near, setNear] = useState(false);
  const [opening, setOpening] = useState(false);
  const { says, frame, words } = asked ? { says: "Building" as const } : buildOf(board, design);
  const { name } = design;
  const works = says === "Building" || says === "Waiting";
  const stops = works && near && !!frame;
  const tip = stops ? `Stop building ${name}` : (words ?? (says === "Built" ? `Open ${name}` : says === "Try again" ? `Build ${name} again` : says === "Continue" ? `Go on building ${name}` : `${says} ${name}`));
  const click = () => {
    if (opening) return;
    if (says === "Built") return setOpening(true), void seeInApp(session, frame!).finally(() => setOpening(false));
    if (stops) return void stopBuilding(session, frame.id);
    if (works) return;
    setAsked(true);
    setNear(false);
    void act(session, { verb: "build", frame: design.frame }).finally(() => setAsked(false));
  };
  return (
    <Tooltip>
      <TooltipTrigger
        delay={0}
        render={
          <button
            type="button"
            aria-label={tip}
            disabled={disabled}
            aria-disabled={(works && !stops) || undefined}
            onClick={click}
            onPointerEnter={() => setNear(true)}
            onPointerLeave={() => setNear(false)}
            onFocus={() => setNear(true)}
            onBlur={() => setNear(false)}
            className={cx("flex h-7 min-w-18 shrink-0 items-center justify-center gap-1 rounded-capsule px-3 text-sm font-medium outline-none focus-visible:focus-ring disabled:opacity-disabled", works || says === "Built" ? "bg-fill hover:bg-fill-hover" : "bg-foreground text-background hover:opacity-90", works && !stops ? "cursor-default" : "cursor-pointer")}
          />
        }
      >
        {stops ? "Stop" : opening ? <span className="shimmer">Opening</span> : says === "Building" ? <span className="shimmer" data-shimmer="">Building</span> : says === "Built" ? <><Check className="size-icon-sm" />Built</> : says}
      </TooltipTrigger>
      <TooltipContent side="top">{tip}</TooltipContent>
    </Tooltip>
  );
}

/** The foot of a set's card: which design is shown, and what to do with it. Drafts have no `side`: they can only be looked through, and `children` says what is still drawn. */
export function ControlRow({ session, board, designs, at, onAt, commenting, onCommenting, offline = false, side, children }: {
  session: string;
  board: Board | null;
  designs: BoardDesign[];
  at: number;
  onAt: (at: number) => void;
  commenting: boolean;
  onCommenting: (on: boolean) => void;
  offline?: boolean;
  side?: { tooltip: string; icon: ReactNode; onClick: () => void };
  children?: ReactNode;
}) {
  const design = designs[at]!;
  // One drawn again since has its own card; one with nothing to see yet can't be judged.
  const off = offline || !isNewest(board, design) || !(design.url || design.shot);
  const gone = side && goneWords(board, design);
  const step = (by: number) => onAt((at + by + designs.length) % designs.length);
  const several = designs.length > 1;
  const name = <span className="truncate font-medium">{design.name}</span>;
  return (
    <div className="flex h-11 items-center gap-1 border-t border-divider px-2">
      {several && <Quiet tooltip="Previous" shortcut="←" onClick={() => step(-1)}><ChevronLeft /></Quiet>}
      {several && <Quiet tooltip="Next" shortcut="→" onClick={() => step(1)}><ChevronRight /></Quiet>}
      {several ? (
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger
              delay={0}
              render={
                <DropdownMenuTrigger className="flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-capsule px-2.5 text-sm outline-none hover:bg-fill aria-expanded:bg-fill focus-visible:focus-ring">
                  {name}
                  <span className="shrink-0 text-muted-foreground tabular-nums">{at + 1} of {designs.length}</span>
                  <ChevronDown className="size-icon-xs shrink-0 text-muted-foreground" />
                </DropdownMenuTrigger>
              }
            />
            <TooltipContent side="top">Choose a design</TooltipContent>
          </Tooltip>
          <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-56 bg-popover!">
            <DropdownMenuRadioGroup value={design.name} onValueChange={(next) => onAt(designs.findIndex((each) => each.name === next))}>
              {designs.map((each, index) => {
                const { says } = buildOf(board, each);
                return (
                  <DropdownMenuRadioItem key={each.name} value={each.name} indicator={<Check className="size-icon-md" />}>
                    <span className="min-w-3 text-muted-foreground tabular-nums">{index + 1}</span>
                    <span className="min-w-0 flex-1 truncate">{each.name}</span>
                    {(says === "Built" || says === "Building" || says === "Waiting") && <span className="text-xs text-muted-foreground">{says}</span>}
                  </DropdownMenuRadioItem>
                );
              })}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span className="flex min-w-0 px-2 text-sm">{name}</span>
      )}
      <span className="flex-1" />
      {children}
      {side && (
        <>
          {gone && <span className="shrink-0 px-2 text-sm text-muted-foreground">{gone}</span>}
          {!gone && <Quiet tooltip={commenting ? "Stop commenting" : "Comment"} pressed={commenting} disabled={off} onClick={() => onCommenting(!commenting)}><Comment /></Quiet>}
          <CopyDesign key={`copy ${design.name}`} shot={design.shot} />
          {gone !== "Taken out" && <Quiet tooltip={side.tooltip} onClick={side.onClick}>{side.icon}</Quiet>}
          {!gone && <span className="w-1 shrink-0" />}
          {!gone && <BuildButton key={design.name} session={session} board={board} design={design} disabled={off} />}
        </>
      )}
    </div>
  );
}
