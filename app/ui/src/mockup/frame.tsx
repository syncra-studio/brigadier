// A frame on the board: its live page (or its picture once the page's server is gone), its label, its pins and a
// finding's side-by-side comparison.
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { hasPage, type Board, type BoardFrame, type BoardPin } from "../../../shared/mockup";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Check, Play, Reload, Warning, X } from "../icons";
import { showToast } from "../components/toast";
import { act, wakePage } from "./acts";
import { stageEl } from "./engine";
import { agentOf, dimmed, frameTag, pinState } from "../../../shared/board";
import { pickEl, setView, useBoard, useFeaturesOf, useSession, useView, wholeFrame } from "./board";
import { findIn, loadedPage, onReload, pageName, seenRect, useBlankPage } from "./page";

/** Plays a frame: its own live page fills the tab, so it keeps its state and never loads again. */
export const openPlay = (session: string, frame: string) => setView(session, { play: { frame, device: "desktop" } });
/** Back to the canvas, at once: Back, Escape and the dark edge around the page all come here. */
export const closePlay = (session: string) => setView(session, { play: null });
/** Whether a frame's saved page error still has a live agent fixing it. */
const fixing = (board: Board | null, frame: BoardFrame) =>
  !!frame.error &&
  board?.phase !== "shipped" &&
  (frame.state === "drawing" ||
    !!board?.agents.some((a) => a.frame === frame.id && a.role !== "reviewer" && (a.state === "working" || a.state === "waiting" || (a.state === "idle" && a.line === "Fixing a page error"))));
/** Whether a frame can be played right now: drawn to its end, its page or picture there. A direction not chosen plays too. */
export const canPlay = (board: Board | null, broken: Record<string, boolean>, frame: BoardFrame) =>
  frame.state !== "drawing" && !!(frame.url || frame.shot) && !broken[frame.id] && !fixing(board, frame);

/** What a frame shows while its page isn't there to see: its last picture, else the quiet making look. */
const Waiting = ({ shot }: { shot?: string | null }) => (shot ? <img src={shot} alt="" className="frame-page" /> : <div className="frame-making image-making" />);

/**
 * A frame's page: live while its server answers, else the picture last taken of it. Until the page has loaded (the first
 * time, again by itself, or after its server was gone) and shown it isn't an error, it stays hidden behind what it showed
 * before: the browser paints a page with no styles yet, one whose script threw, and its own error page, white.
 */
export function FramePage({ frame, name, reload = 0 }: { frame: BoardFrame; name: string; reload?: number }) {
  const session = useSession();
  const gone = useView((view) => !!view.gone[frame.id]);
  const broken = useView((view) => !!view.broken[frame.id]);
  const fixingErr = useBoard((board) => fixing(board, frame));
  const blank = useBlankPage(name);
  const [retry, setRetry] = useState(0);
  const key = `${frame.url}:${reload}:${retry}`;
  const [loaded, setLoaded] = useState("");
  const loads = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const uncover = async () => {
    const load = ++loads.current;
    const said = await loadedPage(name);
    if (load !== loads.current) return;
    if (said?.broken) setView(session, (view) => ({ broken: { ...view.broken, [frame.id]: true } }));
    if (!said?.gone && !said?.dead) setLoaded(key);
  };
  // Reloaded meanwhile (Play's Reload, or a new url): cancel any queued crash reload.
  useEffect(() => () => clearTimeout(retryTimer.current), [key]);
  useEffect(() => {
    const bump = () => {
      if (name === pageName(session, frame.id)) {
        setView(session, (view) => ({ reloads: { ...view.reloads, [frame.id]: (view.reloads[frame.id] ?? 0) + 1 } }));
      } else {
        setRetry((n) => n + 1);
      }
    };
    const stop = onReload(name, (how) => {
      loads.current++;
      setLoaded("");
      if (!how.crashed) return;
      clearTimeout(retryTimer.current);
      if (how.wait) retryTimer.current = setTimeout(bump, how.wait);
      else bump();
    });
    return () => {
      clearTimeout(retryTimer.current);
      stop();
    };
  }, [name, session, frame.id]);
  if (gone && loaded) setLoaded("");
  if (!frame.url || gone) return <Waiting shot={frame.shot} />;
  const hidden = loaded !== key || broken || blank || fixingErr;
  return (
    <>
      {hidden && <Waiting shot={frame.shot} />}
      <iframe
        key={key}
        name={name}
        src={frame.url}
        title={frame.name}
        tabIndex={-1}
        onLoad={() => void uncover()}
        data-hidden={hidden || undefined}
        sandbox={frame.url.startsWith("mockup:") || frame.url.startsWith("data:") ? "allow-scripts allow-forms" : "allow-scripts allow-forms allow-same-origin"}
        className="frame-page bg-background"
      />
    </>
  );
}

export const FrameView = memo(function FrameView({ id, handOpen = false }: { id: string; handOpen?: boolean }) {
  const session = useSession();
  const f = useBoard((board) => board?.frames.find((each) => each.id === id) ?? null);
  const color = useBoard((board) => (board ? agentOf(board, id)?.color : undefined));
  const dim = useBoard((board) => dimmed(board, id));
  const canRetry = useBoard((board) => !!board && board.phase !== "shipped" && board.picked !== id);
  const fixingErr = useBoard((board) => {
    const frame = board?.frames.find((each) => each.id === id);
    return frame ? fixing(board, frame) : false;
  });
  const broken = useView((view) => !!view.broken[id]) || fixingErr;
  const reload = useView((view) => view.reloads[id] ?? 0);
  const played = useView((view) => view.play?.frame === id);
  const selected = useView((view) => view.selection.some((chip) => chip.frame === id));
  if (!f) return null;
  const built = f.kind === "built";
  const playable = f.state !== "drawing" && !!(f.url || f.shot) && !broken;
  return (
    <div
      data-frame={id}
      data-x={f.x}
      data-y={f.y}
      data-w={f.w}
      data-h={f.h}
      data-group-color={color}
      className={cx("frame-wrap", built && "frame-slide", dim && !selected && "frame-dim", played && "frame-played")}
    >
      <FrameLabel frame={f} handOpen={handOpen} playable={playable} broken={broken} fixing={fixingErr || (broken && f.state === "drawing")} />
      <div className={cx("frame-box", f.url || f.shot ? "frame-live" : "frame-idle", built && !f.url && "frame-starting", handOpen && playable && "cursor-pointer")}>
        <FramePage frame={f} name={pageName(session, id)} reload={reload} />
      </div>
      {f.state === "failed" && !built && (
        <div className="frame-fail">
          <div className="flex w-80 flex-col items-center gap-3 rounded-surface border border-destructive-border bg-card p-4 text-center shadow-mockup-control">
            <Warning className="size-5 text-destructive" />
            <div className="text-sm font-medium">{f.step?.startsWith("Didn't start") ? "This direction didn't start" : f.step ? "This direction failed" : "This direction stopped halfway"}</div>
            <div className="text-xs text-quiet-foreground">{f.step ? f.step.replace(/^Didn't start:\s*/, "") || f.step : "The model stopped answering. What's drawn so far stays."}</div>
            {canRetry && (
              <Button size="sm" variant="secondary" onPointerDown={(e) => e.stopPropagation()} onClick={() => act(session, { verb: "retry", frame: id })}>
                <Reload />
                Retry
              </Button>
            )}
          </div>
        </div>
      )}
      <Pins frame={id} />
    </div>
  );
});

function FrameLabel({ frame: f, handOpen, playable, broken, fixing: isFixing }: { frame: BoardFrame; handOpen: boolean; playable: boolean; broken: boolean; fixing: boolean }) {
  const session = useSession();
  const tool = useView((view) => view.tool);
  const picked = useBoard((board) => board?.picked ?? null);
  const shipped = useBoard((board) => board?.phase === "shipped");
  const color = useBoard((board) => (board ? agentOf(board, f.id)?.color : undefined));
  const selected = useView((view) => view.selection.some((chip) => chip.frame === f.id && !chip.selector));
  const gone = useView((view) => !!view.gone[f.id]);
  const [waking, setWaking] = useState(false);
  const wake = async () => {
    setWaking(true);
    const why = await wakePage(session, f.id);
    setWaking(false);
    if (why) showToast(why, { tone: "error" });
  };
  const built = f.kind === "built";
  return (
    <div
      className="frame-label"
      onPointerDown={(e) => {
        if (tool !== "hand" || !(e.target as Element).closest("[data-frame-title]")) e.stopPropagation();
      }}
    >
      <div className="frame-row">
        <button
          data-frame-title={f.id}
          className={cx("frame-name cursor-pointer", selected && "text-ring")}
          onClick={(e) => {
            if (tool === "hand") {
              if (e.detail === 0 && handOpen && playable) openPlay(session, f.id);
              return;
            }
            if (e.detail < 2) pickEl(session, wholeFrame(f), "add", e.shiftKey);
          }}
          onDoubleClick={() => {
            if (tool !== "hand" && playable) openPlay(session, f.id);
          }}
        >
          {f.name}
        </button>
        <span className="frame-tag frame-level">{frameTag(f)}</span>
        {isFixing ? (
          <span className="frame-tag frame-state">Fixing</span>
        ) : f.state === "drawing" && (
          <span data-group-color={color} className="frame-tag frame-state frame-drawing">
            {built ? (f.step ?? "Building") : "Drawing"}
          </span>
        )}
        {f.state === "stopped" && <span className="frame-tag frame-state">Stopped</span>}
        {built && f.state === "failed" && <span className="frame-tag frame-state">Failed</span>}
        {f.state === "stopped" && !shipped && (
          <button className="frame-btn frame-continue cursor-pointer" onClick={() => act(session, { verb: "continue", frame: f.id })}>
            Continue
          </button>
        )}
        {picked === f.id && (
          <span className="frame-tag frame-state frame-chosen">
            <Check className="size-3" />
            Chosen
          </span>
        )}
        <span className="flex-1" />
        {f.state !== "drawing" && (f.url || f.shot) && !broken && (
          <button className="frame-btn frame-play cursor-pointer" title="Play" aria-label={`Play ${f.name}`} onClick={() => playable && openPlay(session, f.id)}>
            <Play className="size-3.5" />
            <span className="frame-word">Play</span>
          </button>
        )}
        {gone && f.url && (
          <button className="frame-btn frame-reload cursor-pointer" title="Its page's server stopped: start it again" disabled={waking} onClick={() => void wake()}>
            <Reload className="size-3" />
            <span className="frame-word">{waking ? "Starting…" : "Reload"}</span>
          </button>
        )}
        {!built && !shipped && hasPage(f) && picked !== f.id && !broken && (
          <button className="frame-btn frame-build cursor-pointer" onClick={() => act(session, { verb: "build", frame: f.id })}>
            Build this
            {picked && <span className="frame-instead">instead</span>}
          </button>
        )}
      </div>
    </div>
  );
}

// ---------- pins ----------
function Pins({ frame }: { frame: string }) {
  const pins = useBoard((board) => board?.pins);
  const draft = useView((view) => view.draft);
  return (
    <>
      {pins?.filter((pin) => pin.frame === frame).map((pin) => (pin.kind === "finding" ? <FindingPin key={pin.n} pin={pin} /> : <CommentPin key={pin.n} pin={pin} />))}
      {draft?.frame === frame && <Draft />}
    </>
  );
}
const Anchor = ({ x, y, children }: { x: number; y: number; children: ReactNode }) => (
  <div className="pin-anchor" data-x={x} data-y={y} onPointerDown={(e) => e.stopPropagation()}>
    {children}
  </div>
);
function CommentPin({ pin }: { pin: BoardPin }) {
  const session = useSession();
  const open = useView((view) => view.compare === pin.n);
  return (
    <Anchor x={pin.x} y={pin.y}>
      <button
        type="button"
        aria-label={`Comment ${pin.n}`}
        aria-expanded={open}
        className={cx("comment-pin cursor-pointer", pin.state === "done" && "pin-done", pin.state === "working" && "pin-working")}
        onClick={() => setView(session, { compare: open ? null : pin.n, draft: null })}
      >
        {pin.state === "done" ? <Check className="size-3" /> : pin.n}
      </button>
      {open && <CommentPop pin={pin} />}
    </Anchor>
  );
}
function CommentPop({ pin }: { pin: BoardPin }) {
  const session = useSession();
  const pop = usePopSide();
  const state = pinState(pin);
  return (
    <div ref={pop} className="pin-pop glass">
      <div className="flex items-start gap-2">
        <span className="min-w-0 flex-1 break-words whitespace-pre-wrap text-sm">{pin.text}</span>
        <button type="button" className="cursor-pointer text-muted-foreground hover:text-foreground" aria-label="Close" onClick={() => setView(session, { compare: null })}>
          <X className="size-3.5" />
        </button>
      </div>
      {(pin.el?.name || state) && (
        <div className="flex items-center justify-between gap-2 text-xs text-quiet-foreground">
          <span className="truncate">{pin.el?.name}</span>
          {state && <span className={cx("shrink-0", pin.state === "done" && "text-success")}>{state}</span>}
        </div>
      )}
    </div>
  );
}

/** A pin's popover: near the canvas's right edge it opens to the pin's left, so it's never cut off. */
function usePopSide() {
  const pop = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const edge = stageEl()?.getBoundingClientRect().right ?? innerWidth;
    pop.current?.toggleAttribute("data-left", pop.current.getBoundingClientRect().right > edge);
  }, []);
  return pop;
}

/** A comment being written where the comment tool clicked. */
function Draft() {
  const session = useSession();
  const draft = useView((view) => view.draft)!;
  const next = useFeaturesOf(session, (all) => Math.max(0, ...all.flatMap((each) => each.pins.map((pin) => pin.n))) + 1);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const pop = usePopSide();
  const drop = () => setView(session, { draft: null });
  const send = async () => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    setSending(true);
    const { frame, x, y, el } = draft;
    const ok = await act(session, { verb: "pin", frame, x, y, el, text: trimmed });
    setSending(false);
    if (ok) setView(session, (view) => (view.draft?.frame === frame && view.draft.x === x && view.draft.y === y ? { draft: null } : {}));
  };
  return (
    <Anchor x={draft.x} y={draft.y}>
      <div className="comment-pin">{next}</div>
      <div ref={pop} className="pin-pop glass">
        <textarea
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
            if (e.key === "Escape") {
              e.stopPropagation();
              drop();
            }
          }}
          placeholder="Leave feedback..."
          className="min-h-16 w-full resize-none bg-transparent text-sm outline-none placeholder:text-faint-foreground"
        />
        <div className="flex justify-end gap-2">
          <Button size="xs" variant="ghost" onClick={drop}>
            Cancel
          </Button>
          <Button size="xs" disabled={sending || !text.trim()} onClick={() => void send()}>
            Comment
          </Button>
        </div>
      </div>
    </Anchor>
  );
}

// ---------- findings and their comparison ----------
function FindingPin({ pin }: { pin: BoardPin }) {
  const session = useSession();
  const open = useView((view) => view.compare === pin.n);
  return (
    <Anchor x={pin.x} y={pin.y}>
      <button
        className={cx("comment-pin review-pin cursor-pointer", pin.state === "done" && "pin-done", pin.state === "kept" && "pin-kept", pin.state === "working" && "pin-working")}
        onClick={() => setView(session, { compare: open ? null : pin.n })}
      >
        {pin.state === "done" ? <Check className="size-3" /> : pin.n}
      </button>
      {open && <Compare pin={pin} />}
    </Anchor>
  );
}

/** One side: the frame's page, cropped to the thing and scaled to fit, readable first. */
function Crop({ frame, selector }: { frame: BoardFrame; selector: string }) {
  const session = useSession();
  const box = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState(() => seenRect(session, { frame: frame.id, selector }));
  const [width, setWidth] = useState(316);
  useEffect(() => {
    if (selector) void findIn(session, frame.id, [selector]).then(([found]) => found && setRect(found));
  }, [session, frame.id, selector]);
  useLayoutEffect(() => setWidth(box.current?.clientWidth || 316), []);
  const [x, y, w, h] = rect ?? [0, 0, frame.w, Math.min(frame.h, 120)];
  const k = Math.max(0.25, Math.min(1, width / w, 80 / h));
  return (
    <div ref={box} className="compare-crop" data-h={h * k} data-k={k} data-x={-x} data-y={-y} data-pw={frame.w} data-ph={frame.h}>
      <FramePage frame={frame} name={`${pageName(session, frame.id)}:crop`} />
    </div>
  );
}
function Compare({ pin }: { pin: BoardPin }) {
  const session = useSession();
  const board = useBoard((b) => b) as Board;
  const mockup = board.frames.find((f) => f.id === board.picked);
  const built = board.frames.find((f) => f.id === pin.frame);
  const selector = pin.el?.selector ?? "";
  const pop = usePopSide();
  return (
    <div ref={pop} className="pin-pop compare-pop border border-popover-edge bg-popover">
      <div className="flex items-start gap-2">
        <span className="min-w-0 flex-1 text-sm">{pin.text}</span>
        <button className="cursor-pointer text-muted-foreground hover:text-foreground" aria-label="Close" onClick={() => setView(session, { compare: null })}>
          <X className="size-3.5" />
        </button>
      </div>
      {mockup && (
        <div className="flex flex-col gap-1.5 rounded-control bg-fill-subtle p-2">
          <span className="text-xs text-quiet-foreground">Mockup</span>
          <Crop frame={mockup} selector={selector} />
        </div>
      )}
      {built && (
        <div className="flex flex-col gap-1.5 rounded-control bg-fill-subtle p-2">
          <span className="text-xs text-quiet-foreground">Built</span>
          <Crop frame={built} selector={selector} />
        </div>
      )}
    </div>
  );
}
