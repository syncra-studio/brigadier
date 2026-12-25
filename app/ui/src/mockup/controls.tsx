// What to do with a design, in the chat and side by side: build it, comment on it, copy it.
import { type ComponentProps, type ReactNode, useEffect, useState } from "react";

import { buildOf, goneWords } from "../../../shared/board";
import type { Board, BoardDesign } from "../../../shared/mockup";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { copyImage } from "../components/image-save";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Check, Comment, Copy, Play } from "../icons";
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

/** Opens a design over the whole Mockups tab, at real size. */
export const PlayDesign = ({ disabled, onClick }: { disabled?: boolean; onClick: () => void }) => <Quiet tooltip="Play" disabled={disabled} onClick={onClick}><Play /></Quiet>;

/** Whether a card's design is still the newest of its frame: one drawn again since has its own card further down. */
export const isNewest = (board: Board | null, design: BoardDesign) => !goneWords(board, design);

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

/** The foot of a design's card in the chat: its name, and what to do with it. While it's drawn `children` says what is done to it, and it can't be built yet. */
export function ControlRow({ session, board, design, commenting, onCommenting, offline = false, side, onPlay, children }: {
  session: string;
  board: Board | null;
  design: BoardDesign;
  commenting: boolean;
  onCommenting: (on: boolean) => void;
  offline?: boolean;
  side?: { tooltip: string; icon: ReactNode; onClick: () => void };
  onPlay?: () => void;
  children?: ReactNode;
}) {
  // One drawn again since has its own card; one with nothing to see yet can't be judged.
  const off = offline || !isNewest(board, design) || !(design.url || design.shot);
  const gone = side && goneWords(board, design);
  return (
    <div className="flex h-11 items-center gap-1 border-t border-divider px-2">
      <span className="flex min-w-0 px-2 text-sm"><span className="truncate font-medium">{design.name}</span></span>
      <span className="flex-1" />
      {children}
      {side && (
        <>
          {gone && <span className="shrink-0 px-2 text-sm text-muted-foreground">{gone}</span>}
          {!gone && <Quiet tooltip={commenting ? "Stop commenting" : "Comment"} pressed={commenting} disabled={off} onClick={() => onCommenting(!commenting)}><Comment /></Quiet>}
          <CopyDesign shot={design.shot} />
          {onPlay && gone !== "Taken out" && <PlayDesign disabled={!(design.url || design.shot)} onClick={onPlay} />}
          {gone !== "Taken out" && <Quiet tooltip={side.tooltip} onClick={side.onClick}>{side.icon}</Quiet>}
          {!gone && !children && <span className="w-1 shrink-0" />}
          {!gone && !children && <BuildButton session={session} board={board} design={design} disabled={off} />}
        </>
      )}
    </div>
  );
}
