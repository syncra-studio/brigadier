// Shared frame header controls used both on the canvas (frame.tsx) and in full screen (play.tsx):
// version stepper (shown only from 2+ versions) and Build this -> Building + Stop building -> Built + See it in your app.
import { roleOf } from "../../../shared/board";
import { hasPage, type Board, type BoardFrame } from "../../../shared/mockup";
import { TooltipIconButton } from "../components/icon-button";
import { Check, ChevronLeft, ChevronRight, ExternalLink, SidebarSpinner } from "../icons";
import { buildFrame, seeInApp, stepVersion, stopBuilding } from "./acts";
import { useBoard, useSession } from "./board";

/** A frame's build state, read from the board's pick, phase and built frame. */
export function frameBuildState(board: Board | null, frame: BoardFrame): "idle" | "building" | "built" {
  if (!board) return "idle";
  const builder = roleOf(board, "builder");
  const built = board.frames.findLast((f) => f.kind === "built");
  if (frame.kind === "built") {
    if (frame.state === "drawing" || builder?.state === "working") return "building";
    return frame.state === "ready" ? "built" : "idle";
  }
  if (board.picked !== frame.id) return "idle";
  if (board.phase === "building" || built?.state === "drawing" || builder?.state === "working") return "building";
  if (board.phase === "built" || built?.state === "ready") return "built";
  return "idle";
}

/** Back and forward version arrows with "Version X of Y", shown only when a drawing has 2+ versions. */
export function VersionControls({ frame, offline = false }: { frame: BoardFrame; offline?: boolean }) {
  const session = useSession();
  const total = frame.versions ?? 1;
  if (total < 2) return null;
  const current = Math.max(1, Math.min(total, frame.version ?? total));
  const worktreeGone = !!(frame as BoardFrame & { worktreeGone?: boolean }).worktreeGone;
  if (worktreeGone) {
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

/** Build this -> Building + Stop building -> Built + See it in your app. */
export function BuildControls({ frame, broken = false, offline = false }: { frame: BoardFrame; broken?: boolean; offline?: boolean }) {
  const session = useSession();
  const board = useBoard((each) => each);
  const state = frameBuildState(board, frame);

  if (state === "building") {
    return (
      <div className="frame-build-group flex shrink-0 items-center gap-1.5">
        <span className="inline-flex h-6.5 items-center gap-1.5 rounded-capsule bg-fill-subtle px-2.5 text-xs font-medium text-foreground">
          <SidebarSpinner className="size-3 motion-safe:animate-row-spin" />
          Building
        </span>
        <button
          type="button"
          disabled={offline}
          onClick={() => void stopBuilding(session, frame.id)}
          className="frame-btn cursor-pointer disabled:cursor-not-allowed disabled:opacity-disabled"
        >
          Stop building
        </button>
      </div>
    );
  }

  if (state === "built") {
    return (
      <div className="frame-build-group flex shrink-0 items-center gap-1.5">
        <span className="frame-tag frame-chosen h-6.5 px-2.5 text-xs font-medium">
          <Check className="size-3" />
          Built
        </span>
        <button
          type="button"
          onClick={() => seeInApp(session, board, frame)}
          className="frame-btn frame-play cursor-pointer"
        >
          <span>See it in your app</span>
          <ExternalLink className="size-3" />
        </button>
      </div>
    );
  }

  if (frame.kind !== "direction") return null;
  const ready = hasPage(frame) && !broken && frame.state !== "drawing";
  return (
    <button
      type="button"
      disabled={offline || !ready}
      onClick={() => void buildFrame(session, frame.id)}
      className="frame-btn frame-build cursor-pointer disabled:cursor-not-allowed disabled:opacity-disabled"
    >
      Build this
    </button>
  );
}
