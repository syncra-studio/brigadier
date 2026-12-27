// What to do with a design in the Mockups tab: build it, play it, copy it.
import { type ComponentProps, useEffect, useState } from "react";

import { buildOf } from "../../../shared/board";
import type { Board, BoardDesign } from "../../../shared/mockup";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { copyImage } from "../components/image-save";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Check, Copy, Play } from "../icons";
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

/** `quiet`: an older round's, which the newest one's stands out from. */
export function BuildButton({ session, board, design, disabled, quiet }: { session: string; board: Board; design: BoardDesign; disabled: boolean; quiet?: boolean }) {
  const [asked, setAsked] = useState(false);
  const [opening, setOpening] = useState(false);
  const { says, frame, words } = asked ? { says: "Building" as const } : buildOf(board, design);
  const { name } = design;
  const works = says === "Building" || says === "Waiting";
  const tip = works ? `Stop building ${name}` : (words ?? (says === "Built" ? `Open ${name}` : says === "Try again" ? `Build ${name} again` : says === "Continue" ? `Go on building ${name}` : `${says} ${name}`));
  const click = () => {
    if (opening) return;
    if (says === "Built") return setOpening(true), void seeInApp(session, frame!).finally(() => setOpening(false));
    if (works) return void (frame && stopBuilding(session, frame.id));
    setAsked(true);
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
            aria-disabled={(works && !frame) || undefined}
            // Stop is where Build was: a second click of the same press never stops it.
            onClick={(event) => event.detail > 1 || click()}
            className={cx("flex h-7 min-w-18 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-capsule px-3 text-sm font-medium outline-none focus-visible:focus-ring disabled:cursor-default disabled:opacity-disabled", quiet || works || says === "Built" ? "bg-fill hover:bg-fill-hover" : "bg-foreground text-background hover:opacity-90")}
          />
        }
      >
        {works ? "Stop" : opening ? <span className="shimmer">Opening</span> : says === "Built" ? <><Check className="size-icon-sm" />Built</> : says}
      </TooltipTrigger>
      <TooltipContent side="top">{tip}</TooltipContent>
    </Tooltip>
  );
}
