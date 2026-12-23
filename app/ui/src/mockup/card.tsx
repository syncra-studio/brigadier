// The thread's Mockups card ("Pictures first"): shows each drawing's saved picture directly in the chat,
// with fixed heights per layout count so loading pictures and phase transitions never jump the thread.
import { useState } from "react";

import { directions, featureId, frameWords, frameWork, notStarted } from "../../../shared/board";
import { boardStatus, nextVersion, type Board, type BoardFrame } from "../../../shared/mockup";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Check, SidebarClock, SidebarSpinner } from "../icons";
import { act, buildFrame, seeInApp, stopBuilding } from "./acts";
import { setView } from "./board";

export type BoardCardProps = {
  session: string;
  board: Board;
  multiArea?: boolean;
  offline?: boolean;
  onOpen: (feature: number) => void;
};

/** Fixed picture heights per count so Ready -> Building -> Built and Drawing -> Ready never shift the thread. */
function pictureHeightClass(count: number, multiArea: boolean): string {
  if (count >= 3) return "board-card-pic-3";
  if (count === 2) return "board-card-pic-2";
  return multiArea ? "board-card-pic-1-compact" : "board-card-pic-1";
}

function hasWebUrl(url?: string | null): boolean {
  return Boolean(url && /^https?:\/\//i.test(url));
}

function OpenAction({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <Button
      size="inline"
      variant="ghost"
      aria-label={`Open ${label}`}
      onClick={onClick}
      className="-me-1 h-control-xs rounded-capsule px-1 text-muted-foreground hover:text-foreground"
    >
      Open
    </Button>
  );
}

/** Always renders a saved picture or a quiet placeholder, never a live page. */
function Picture({ shot, title, state }: { shot?: string | null; title: string; state: BoardFrame["state"] }) {
  const [failedShot, setFailedShot] = useState<string | null>(null);
  const src = shot && shot !== failedShot ? shot : null;
  const muted = state === "stopped" || state === "failed";

  return (
    <div className="relative size-full overflow-hidden bg-mockup-stage">
      {src && (
        <img
          src={src}
          alt={title}
          draggable={false}
          decoding="async"
          loading="lazy"
          onError={() => setFailedShot(src)}
          className={cx("relative block size-full object-cover object-top select-none", state === "drawing" ? "opacity-45" : muted && "opacity-75")}
        />
      )}
      {/* Over the picture too: a whole drawing being changed. */}
      {state === "drawing" && <div aria-hidden className="absolute inset-0 image-making" />}
    </div>
  );
}

function DirectionTile({
  session,
  board,
  frame,
  heightClass,
  tileClass,
  compact,
  offline,
  onOpenFrame,
}: {
  session: string;
  board: Board;
  frame: BoardFrame;
  heightClass: string;
  tileClass?: string;
  compact: boolean;
  offline: boolean;
  onOpenFrame: (frameId: string) => void;
}) {
  const work = frameWork(board, frame);
  const words = frameWords(board, frame);
  const isReady = frame.state === "ready";
  const isFailed = frame.state === "failed";
  const isStopped = frame.state === "stopped";
  const isPending = notStarted(board, frame);
  const canOpen = !isPending;

  return (
    <div className={cx("flex min-w-0 flex-col", tileClass)}>
      <button
        type="button"
        disabled={!canOpen}
        aria-label={canOpen ? `Open ${frame.name} in Mockups` : `${frame.name} not started`}
        onClick={() => canOpen && onOpenFrame(frame.id)}
        className={cx(
          "group/pic board-card-pic relative block w-full overflow-hidden rounded-surface border border-code-card-edge bg-mockup-stage text-start focus-visible:focus-ring",
          heightClass,
          canOpen ? "cursor-pointer hover:border-resize-line" : "cursor-default",
        )}
      >
        <Picture shot={frame.shot} title={frame.name} state={frame.state} />
      </button>

      <div className="mt-2 flex h-control-sm min-w-0 items-center gap-1">
        <span
          title={frame.name}
          className={cx(
            "truncate font-medium",
            compact ? "text-xs" : "text-label",
            isPending ? "text-muted-foreground" : "text-foreground",
            isReady && !words ? "min-w-0 flex-1" : "max-w-1/2 shrink-0",
          )}
        >
          {frame.name}
        </span>

        {work && (
          <span title={words} className="ms-auto inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            {work === "waiting" ? <SidebarClock className="size-icon-xs shrink-0" /> : <SidebarSpinner className="size-icon-xs shrink-0 text-foreground motion-safe:animate-row-spin" />}
            <span className="truncate">{words}</span>
          </span>
        )}

        {isPending && <span className="ms-auto shrink-0 text-xs text-faint-foreground">{words}</span>}

        {(isStopped || isFailed) && (
          <div className="ms-auto flex min-w-0 items-center gap-1.5">
            <span title={words} className="min-w-0 truncate text-xs text-destructive">
              {words}
            </span>
            <Button
              size="xs"
              variant="default"
              disabled={offline}
              onClick={() => void act(session, { verb: isFailed ? "retry" : "continue", frame: frame.id })}
            >
              {isFailed ? "Retry" : "Continue"}
            </Button>
          </div>
        )}

        {isReady && words && (
          <span title={words} className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {words}
          </span>
        )}

        {isReady && (
          <div className="flex shrink-0 items-center gap-1">
            <Button size="xs" variant="default" disabled={offline} onClick={() => void buildFrame(session, frame.id)}>
              Build this
            </Button>
            {/* Its picture opens it too, where words need the room. */}
            {!words && <OpenAction label={frame.name} onClick={() => onOpenFrame(frame.id)} />}
          </div>
        )}
      </div>
    </div>
  );
}

function StoppedOrFailedView({
  session,
  board,
  frame,
  name,
  heightClass,
  offline,
  onOpenFrame,
}: {
  session: string;
  board: Board;
  frame: BoardFrame;
  name: string;
  heightClass: string;
  offline: boolean;
  onOpenFrame: (frameId: string) => void;
}) {
  const isFailed = frame.state === "failed";
  const reason = nextVersion(frame) ? frameWords(board, frame) : frame.error || frame.step || (isFailed ? "Failed before finishing" : "Stopped before finishing");

  return (
    <div className="flex min-w-0 flex-col">
      <button
        type="button"
        aria-label={`Open ${name} in Mockups`}
        onClick={() => onOpenFrame(frame.id)}
        className={cx(
          "board-card-pic relative block w-full cursor-pointer overflow-hidden rounded-surface border border-code-card-edge bg-mockup-stage text-start hover:border-resize-line focus-visible:focus-ring",
          heightClass,
        )}
      >
        <Picture shot={frame.shot ?? board.frames.find((f) => f.id === board.picked)?.shot} title={name} state={frame.state} />
      </button>

      <div className="mt-2 flex h-control-sm min-w-0 items-center gap-2">
        <span title={name} className="min-w-0 shrink truncate text-label font-medium text-foreground">
          {name}
        </span>
        <span title={reason} className="min-w-0 flex-1 truncate text-xs text-destructive">
          {reason}
        </span>
        <Button
          size="xs"
          variant="default"
          disabled={offline}
          onClick={() => void act(session, { verb: isFailed && frame.kind === "direction" ? "retry" : "continue", frame: frame.id })}
        >
          {isFailed ? "Retry" : "Continue"}
        </Button>
      </div>
    </div>
  );
}

/** The chat card for one Mockups app area. */
export function BoardCard({ session, board, multiArea = false, offline = false, onOpen }: BoardCardProps) {
  const fid = featureId(board);
  const dirs = directions(board);
  const list = dirs.length ? dirs : board.frames;
  const status = boardStatus(board);
  const built = board.frames.findLast((f) => f.kind === "built");
  const heightClass = pictureHeightClass(list.length || 1, multiArea);
  // After the build, a drawing held at a usage limit says so on its own tile: the build isn't what waits.
  const drawing = status.phase === "drawing" || (status.phase === "waiting" && built?.state === "ready" && !frameWork(board, built));

  const openFrame = (frameId?: string) => {
    if (frameId) setView(session, (view) => ({ focused: { ...view.focused, [fid]: frameId } }));
    onOpen(fid);
  };

  let body: React.ReactNode;

  if (!list.length) {
    const title = board.title || "Mockups";
    body = (
      <div className="flex min-w-0 flex-col">
        <button
          type="button"
          aria-label={`Open ${title} in Mockups`}
          onClick={() => openFrame()}
          className={cx(
            "board-card-pic relative block w-full cursor-pointer overflow-hidden rounded-surface border border-code-card-edge bg-mockup-stage text-start hover:border-resize-line focus-visible:focus-ring",
            heightClass,
          )}
        >
          <Picture title={title} state="drawing" />
        </button>
        <div className="mt-2 flex h-control-sm min-w-0 items-center gap-2">
          <span className="min-w-0 truncate text-label font-medium text-muted-foreground">{title}</span>
          <span className="ms-auto shrink-0 text-xs text-faint-foreground">Not started</span>
        </div>
      </div>
    );
  } else if (board.picked && !drawing) {
    const chosen = list.find((f) => f.id === board.picked) ?? board.frames.find((f) => f.id === board.picked) ?? list[0]!;
    const others = dirs.filter((f) => f.id !== chosen.id);
    const buildTarget = built ?? chosen;
    const isBuilding = status.phase === "building" || status.phase === "waiting";
    const isBuilt = status.phase === "built";

    if (isBuilding) {
      const side = others.slice(0, 2);
      const waiting = status.phase === "waiting";
      const line = (built && frameWords(board, built)) || "Building";
      body = (
        <div className="flex min-w-0 flex-col">
          <div className={cx("flex min-w-0 gap-2.5", heightClass)}>
            <button
              type="button"
              aria-label={`Open ${chosen.name} in Mockups`}
              onClick={() => openFrame(chosen.id)}
              className="group/pic board-card-pic relative block h-full min-w-0 flex-1 cursor-pointer overflow-hidden rounded-surface border border-resize-line bg-mockup-stage text-start hover:border-input focus-visible:focus-ring"
            >
              <Picture shot={built?.shot ?? chosen.shot} title={chosen.name} state={built?.shot || chosen.shot ? "ready" : "drawing"} />
              {!waiting && (
                <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-fill">
                  <span className="block size-full bg-progress motion-safe:animate-pulse" />
                </span>
              )}
            </button>

            {side.length > 0 && (
              <div className={cx("board-card-build-side", side.length >= 2 ? "board-card-build-side-2" : "board-card-build-side-1")}>
                {side.map((other) => (
                  <button
                    key={other.id}
                    type="button"
                    title={other.name}
                    aria-label={`Open ${other.name} in Mockups`}
                    onClick={() => openFrame(other.id)}
                    className={cx(
                      "board-card-side-pic relative block w-full cursor-pointer overflow-hidden rounded-control border border-code-card-edge bg-mockup-stage opacity-45 hover:border-resize-line hover:opacity-100 focus-visible:opacity-100 focus-visible:focus-ring",
                      side.length >= 2 ? "min-h-0 flex-1" : "h-28",
                    )}
                  >
                    <Picture shot={other.shot} title={other.name} state={other.state} />
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="mt-2 flex h-control-sm min-w-0 items-center gap-2">
            <span title={chosen.name} className="min-w-0 shrink truncate text-label font-medium text-foreground">
              {chosen.name}
            </span>
            <span className="inline-flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
              {waiting ? (
                <SidebarClock className="size-icon-xs shrink-0" />
              ) : (
                <SidebarSpinner className="size-icon-xs shrink-0 text-foreground motion-safe:animate-row-spin" />
              )}
              <span className="truncate">{line}</span>
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <Button size="xs" variant="soft" disabled={offline} onClick={() => void stopBuilding(session, buildTarget.id)}>
                {built?.state === "ready" ? "Stop" : "Stop building"}
              </Button>
              <OpenAction label={chosen.name} onClick={() => openFrame(chosen.id)} />
            </div>
          </div>
        </div>
      );
    } else if (isBuilt) {
      const canSeeInApp = hasWebUrl(built?.url) || hasWebUrl(chosen.url);
      body = (
        <div className="flex min-w-0 flex-col">
          <button
            type="button"
            aria-label={`Open ${chosen.name} in Mockups`}
            onClick={() => openFrame(buildTarget.id)}
            className={cx(
              "board-card-pic relative block w-full cursor-pointer overflow-hidden rounded-surface border border-code-card-edge bg-mockup-stage text-start hover:border-resize-line focus-visible:focus-ring",
              heightClass,
            )}
          >
            <Picture shot={built?.shot ?? chosen.shot} title={chosen.name} state="ready" />
          </button>

          <div className="mt-2 flex h-control-sm min-w-0 items-center gap-2">
            <span title={chosen.name} className="min-w-0 truncate text-label font-medium text-foreground">
              {chosen.name}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
              <Check className="size-icon-xs text-success" />
              Built
            </span>
            <div className="ms-auto flex shrink-0 items-center gap-1">
              {canSeeInApp && (
                <Button size="xs" variant="soft" onClick={() => seeInApp(session, board, buildTarget)}>
                  See it in your app
                </Button>
              )}
              <OpenAction label={chosen.name} onClick={() => openFrame(buildTarget.id)} />
            </div>
          </div>
        </div>
      );
    } else {
      body = (
        <StoppedOrFailedView
          session={session}
          board={board}
          frame={buildTarget}
          name={chosen.name}
          heightClass={heightClass}
          offline={offline}
          onOpenFrame={openFrame}
        />
      );
    }
  } else if (list.length === 1 && (list[0]!.state === "stopped" || list[0]!.state === "failed")) {
    const only = list[0]!;
    body = (
      <StoppedOrFailedView
        session={session}
        board={board}
        frame={only}
        name={only.name}
        heightClass={heightClass}
        offline={offline}
        onOpenFrame={openFrame}
      />
    );
  } else if (list.length >= 3) {
    body = (
      <div className="board-card-grid-3">
        {list.map((frame) => (
          <DirectionTile
            key={frame.id}
            session={session}
            board={board}
            frame={frame}
            heightClass={heightClass}
            tileClass="board-card-tile-3"
            compact
            offline={offline}
            onOpenFrame={openFrame}
          />
        ))}
      </div>
    );
  } else if (list.length === 2) {
    body = (
      <div className="board-card-grid-2">
        {list.map((frame) => (
          <DirectionTile
            key={frame.id}
            session={session}
            board={board}
            frame={frame}
            heightClass={heightClass}
            tileClass="board-card-tile-2"
            compact={false}
            offline={offline}
            onOpenFrame={openFrame}
          />
        ))}
      </div>
    );
  } else {
    body = (
      <DirectionTile
        session={session}
        board={board}
        frame={list[0]!}
        heightClass={heightClass}
        compact={false}
        offline={offline}
        onOpenFrame={openFrame}
      />
    );
  }

  if (multiArea && board.title) {
    return (
      <section aria-label={board.title} className="board-card flex min-w-0 flex-col gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">{board.title}</h3>
        {body}
      </section>
    );
  }

  return <div className="board-card">{body}</div>;
}
