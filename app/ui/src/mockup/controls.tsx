// Shared frame header controls used both on the canvas (frame.tsx) and in full screen (play.tsx):
// version stepper (shown only from 2+ versions), what is being drawn or built, and Build this -> Picked on the drawing,
// Building + Stop building -> Built + See it in your app on its Built frame alone.
import { type ComponentProps, type ReactNode, useEffect, useState } from "react";

import { frameWords, frameWork } from "../../../shared/board";
import { type Board, type BoardDesign, hasPage, nextVersion, type BoardFrame } from "../../../shared/mockup";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "../components/menu";
import { copyImage } from "../components/image-save";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Check, ChevronLeft, ChevronRight, ChevronUp, Comment, Copy, ExternalLink, Reload, SidebarClock, SidebarSpinner } from "../icons";
import { act, buildFrame, seeInApp, stepVersion, stopBuilding } from "./acts";
import { useBoard, useSession } from "./board";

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

/** A design's build as its button says it, from the board alone. */
function buildOf(board: Board | null, design: BoardDesign): { says: "Build" | "Building" | "Waiting" | "Built" | "Try again" | "Continue"; frame?: BoardFrame; words?: string } {
  if (board?.picked !== design.frame) return { says: "Build" };
  const frame = board.frames.findLast((f) => f.kind === "built");
  if (!frame) return { says: "Building" };
  const work = frameWork(board, frame);
  if (work === "waiting") return { says: "Waiting", frame, words: frameWords(board, frame) };
  if (work) return { says: "Building", frame };
  return { says: frame.state === "ready" ? "Built" : frame.state === "failed" ? "Try again" : "Continue", frame };
}

/** Whether a card's design is still the newest of its frame: one drawn again since has its own card further down. */
export const isNewest = (board: Board | null, design: BoardDesign) => board?.frames.find((f) => f.id === design.frame)?.url === design.url;

function BuildButton({ session, board, design, disabled }: { session: string; board: Board | null; design: BoardDesign; disabled: boolean }) {
  const [asked, setAsked] = useState(false);
  // Stop shows once the pointer or the keyboard comes to it, never under the click that chose Build.
  const [near, setNear] = useState(false);
  const { says, frame, words } = asked ? { says: "Building" as const } : buildOf(board, design);
  const { name } = design;
  const works = says === "Building" || says === "Waiting";
  const stops = works && near && !!frame;
  const tip = stops ? `Stop building ${name}` : (words ?? (says === "Built" ? `Open ${name}` : says === "Try again" ? `Build ${name} again` : says === "Continue" ? `Go on building ${name}` : `${says} ${name}`));
  const click = () => {
    if (says === "Built") return void seeInApp(session, board, frame!);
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
        {stops ? "Stop" : says === "Building" ? <span className="shimmer" data-shimmer="">Building</span> : says === "Built" ? <><Check className="size-icon-sm" />Built</> : says}
      </TooltipTrigger>
      <TooltipContent side="top">{tip}</TooltipContent>
    </Tooltip>
  );
}

/** The one row of controls under designs, in the chat and side by side: `side` goes to the other of the two. */
export function ControlRow({ session, board, designs, at, onAt, commenting, onCommenting, offline = false, side }: {
  session: string;
  board: Board | null;
  designs: BoardDesign[];
  at: number;
  onAt: (at: number) => void;
  commenting: boolean;
  onCommenting: (on: boolean) => void;
  offline?: boolean;
  side: { tooltip: string; icon: ReactNode; onClick: () => void };
}) {
  const design = designs[at]!;
  const old = !isNewest(board, design);
  const step = (by: number) => onAt((at + by + designs.length) % designs.length);
  const arrow = "h-full! w-9! rounded-none! text-muted-foreground hover:text-foreground";
  return (
    <div className="relative z-10 flex h-8.5 items-center justify-between gap-2 animate-fade-in">
      <div className="flex w-19 min-w-8.5"><Round tooltip={side.tooltip} onClick={side.onClick}>{side.icon}</Round></div>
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
        <TooltipIconButton tooltip="Next" shortcut="→" side="top" disabled={designs.length < 2} onClick={() => step(1)} className={arrow}><ChevronRight /></TooltipIconButton>
        <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
        <BuildButton key={design.name} session={session} board={board} design={design} disabled={offline || old} />
      </div>
      <div className="flex shrink-0 gap-2">
        <Round tooltip={commenting ? "Stop commenting" : "Comment"} pressed={commenting} disabled={offline || old} onClick={() => onCommenting(!commenting)}><Comment /></Round>
        <CopyDesign key={design.name} shot={design.shot} />
      </div>
    </div>
  );
}

/** Back and forward version arrows with "Version X of Y", shown only when a drawing has 2+ versions; while
 *  the next one is drawn, FrameStatus names that one in their place. */
export function VersionControls({ frame, offline = false }: { frame: BoardFrame; offline?: boolean }) {
  const session = useSession();
  const total = frame.versions ?? 1;
  if (total < 2 || (frame.state === "drawing" && nextVersion(frame))) return null;
  const current = Math.max(1, Math.min(total, frame.version ?? total));
  if (frame.worktreeGone) {
    return (
      <span
        title="Its designer’s worktree is gone, so other versions can’t be restored"
        className="frame-versions inline-flex shrink-0 items-center rounded-capsule bg-fill-subtle px-2 py-0.5 text-2xs whitespace-nowrap text-muted-foreground tabular-nums"
      >
        Version {current} of {total} · worktree gone
      </span>
    );
  }
  const busy = frame.state === "drawing" || offline;
  return (
    <div role="group" aria-label={`${frame.name} versions`} className="frame-versions inline-flex shrink-0 items-center gap-0.5 rounded-capsule bg-fill-subtle px-1 py-0.5">
      <TooltipIconButton
        tooltip="Earlier version"
        size="icon-xs"
        disabled={busy || current <= 1}
        onClick={() => void stepVersion(session, frame.id, current - 1)}
        className="text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft />
      </TooltipIconButton>
      <span className="px-1 text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
        Version {current} of {total}
      </span>
      <TooltipIconButton
        tooltip="Later version"
        size="icon-xs"
        disabled={busy || current >= total}
        onClick={() => void stepVersion(session, frame.id, current + 1)}
        className="text-muted-foreground hover:text-foreground"
      >
        <ChevronRight />
      </TooltipIconButton>
    </div>
  );
}

/** What a frame is being made into, or how that ended, beside its name: nothing once it's ready. */
export function FrameStatus({ frame }: { frame: BoardFrame }) {
  const board = useBoard((each) => each);
  const words = frameWords(board, frame);
  const work = frameWork(board, frame);
  if (!words) return null;
  return (
    <span
      role="status"
      title={words}
      className={cx(
        "frame-status inline-flex min-w-0 items-center gap-1.5 text-xs",
        work && "h-6.5 rounded-capsule bg-fill-subtle px-2.5 font-medium",
        frame.state === "failed" ? "text-destructive" : work === "working" ? "text-foreground" : "text-muted-foreground",
      )}
    >
      {work === "working" && <SidebarSpinner className="size-3 shrink-0 motion-safe:animate-row-spin" />}
      {work === "waiting" && <SidebarClock className="size-3 shrink-0" />}
      <span className="truncate">{words}</span>
    </span>
  );
}

const BTN = "frame-btn cursor-pointer disabled:cursor-not-allowed disabled:opacity-disabled";

/** What the user can do with a frame: build a drawing, or stop, go on with or open its build. */
export function BuildControls({ frame, broken = false, offline = false }: { frame: BoardFrame; broken?: boolean; offline?: boolean }) {
  const session = useSession();
  const board = useBoard((each) => each);

  if (frame.kind === "built") {
    if (frameWork(board, frame)) {
      return (
        <button type="button" disabled={offline} onClick={() => void stopBuilding(session, frame.id)} className={cx(BTN, "frame-build-group")}>
          {frame.state === "ready" ? "Stop" : "Stop building"}
        </button>
      );
    }
    if (frame.state !== "ready") {
      return (
        <button type="button" disabled={offline} onClick={() => void act(session, { verb: "continue", frame: frame.id })} className={cx(BTN, "frame-build-group")}>
          {frame.state === "failed" && <Reload className="size-3" />}
          {frame.state === "failed" ? "Retry" : "Continue"}
        </button>
      );
    }
    return (
      <div className="frame-build-group flex shrink-0 items-center gap-1.5">
        <span className="frame-tag frame-chosen h-6.5 px-2.5 text-xs font-medium">
          <Check className="size-3" />
          Built
        </span>
        <button type="button" onClick={() => seeInApp(session, board, frame)} className="frame-btn frame-play cursor-pointer">
          <span>See it in your app</span>
          <ExternalLink className="size-3" />
        </button>
      </div>
    );
  }

  // Its build is told and stopped on its Built frame alone.
  if (board?.picked === frame.id) {
    return (
      <span className="frame-tag h-6.5 px-2.5 text-xs font-medium">
        <Check className="size-3" />
        Picked
      </span>
    );
  }
  const ready = hasPage(frame) && !broken && frame.state !== "drawing";
  return (
    <button type="button" disabled={offline || !ready} onClick={() => void buildFrame(session, frame.id)} className={cx(BTN, "frame-build")}>
      Build this
    </button>
  );
}
