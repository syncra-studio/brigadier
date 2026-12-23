// Shared frame header controls used both on the canvas (frame.tsx) and in full screen (play.tsx):
// version stepper (shown only from 2+ versions), what is being drawn or built, and Build this -> Picked on the drawing,
// Building + Stop building -> Built + See it in your app on its Built frame alone.
import { frameWords, frameWork } from "../../../shared/board";
import { hasPage, nextVersion, type BoardFrame } from "../../../shared/mockup";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Check, ChevronLeft, ChevronRight, ExternalLink, Reload, SidebarClock, SidebarSpinner } from "../icons";
import { act, buildFrame, seeInApp, stepVersion, stopBuilding } from "./acts";
import { useBoard, useSession } from "./board";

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
