// The row of controls under a set of designs, in the chat and side by side: which one, build it, comment on it, copy it.
import { type ComponentProps, type ReactNode, useEffect, useState } from "react";

import { buildOf } from "../../../shared/board";
import type { Board, BoardDesign } from "../../../shared/mockup";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "../components/menu";
import { copyImage } from "../components/image-save";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Check, ChevronLeft, ChevronRight, ChevronUp, Comment, Copy } from "../icons";
import { act, seeInApp, stopBuilding } from "./acts";

/** The one surface every control in the row sits on. */
const QUIET = "border border-border bg-card shadow-raised";

const Round = (props: ComponentProps<typeof TooltipIconButton>) => (
  <TooltipIconButton {...props} side="top" look="round" className={cx(QUIET, "size-8.5! shrink-0 rounded-capsule! text-muted-foreground! hover:text-foreground! aria-pressed:bg-foreground! aria-pressed:text-background! svg:size-icon-md")} />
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
  return <Round tooltip={copied ? "Copied" : "Copy as image"} disabled={!shot} onClick={copy}>{copied ? <Check className="animate-copied-in motion-reduce:animate-none" /> : <Copy />}</Round>;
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
            className={cx("flex h-full w-19.5 shrink-0 items-center justify-center gap-1 rounded-e-capsule pe-1 text-label font-medium outline-none hover:bg-fill focus-visible:focus-ring disabled:opacity-disabled", works && !stops ? "cursor-default" : "cursor-pointer")}
          />
        }
      >
        {stops ? "Stop" : opening ? <span className="shimmer">Opening</span> : says === "Building" ? <span className="shimmer" data-shimmer="">Building</span> : says === "Built" ? <><Check className="size-icon-sm" />Built</> : says}
      </TooltipTrigger>
      <TooltipContent side="top">{tip}</TooltipContent>
    </Tooltip>
  );
}

/** The one row of controls under designs, in the chat and side by side: `side` goes to the other of the two. Drafts have none, and nothing to do but look through them. */
export function ControlRow({ session, board, designs, at, onAt, commenting, onCommenting, offline = false, side }: {
  session: string;
  board: Board | null;
  designs: BoardDesign[];
  at: number;
  onAt: (at: number) => void;
  commenting: boolean;
  onCommenting: (on: boolean) => void;
  offline?: boolean;
  side?: { tooltip: string; icon: ReactNode; onClick: () => void };
}) {
  const design = designs[at]!;
  // One drawn again since has its own card; one with nothing to see yet can't be judged.
  const off = offline || !isNewest(board, design) || !(design.url || design.shot);
  const step = (by: number) => onAt((at + by + designs.length) % designs.length);
  const arrow = "h-full! w-9! rounded-none! text-muted-foreground hover:text-foreground";
  return (
    <div className="relative z-10 flex h-8.5 items-center justify-between gap-2">
      <div className="flex w-19 min-w-8.5">{side && <Round tooltip={side.tooltip} onClick={side.onClick}>{side.icon}</Round>}</div>
      <div className={cx(QUIET, "flex h-8.5 min-w-0 items-center rounded-capsule")}>
        <TooltipIconButton tooltip="Previous" shortcut="←" side="top" disabled={designs.length < 2} onClick={() => step(-1)} className={cx(arrow, "rounded-s-capsule!")}><ChevronLeft /></TooltipIconButton>
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger
              delay={0}
              render={
                <DropdownMenuTrigger className="flex h-full w-43 min-w-0 cursor-pointer items-center justify-center gap-1.5 text-label outline-none hover:bg-fill aria-expanded:bg-fill focus-visible:focus-ring">
                  <span className="shrink-0 text-muted-foreground tabular-nums">{at + 1} / {designs.length}</span>
                  <span className="truncate font-medium">{design.name}</span>
                  <ChevronUp className="size-icon-xs shrink-0 text-muted-foreground" />
                </DropdownMenuTrigger>
              }
            />
            <TooltipContent side="top">Choose a design</TooltipContent>
          </Tooltip>
          <DropdownMenuContent side="top" align="center" sideOffset={8} className="w-56 bg-popover!">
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
        <TooltipIconButton tooltip="Next" shortcut="→" side="top" disabled={designs.length < 2} onClick={() => step(1)} className={cx(arrow, !side && "rounded-e-capsule!")}><ChevronRight /></TooltipIconButton>
        {side && <span aria-hidden className="h-4 w-px shrink-0 bg-border" />}
        {side && <BuildButton key={design.name} session={session} board={board} design={design} disabled={off} />}
      </div>
      <div className="flex min-w-19 shrink-0 gap-2">
        {side && <Round tooltip={commenting ? "Stop commenting" : "Comment"} pressed={commenting} disabled={off} onClick={() => onCommenting(!commenting)}><Comment /></Round>}
        {side && <CopyDesign key={design.name} shot={design.shot} />}
      </div>
    </div>
  );
}
