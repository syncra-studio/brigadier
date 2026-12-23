// A frame on the board: its live interactive page (or its picture once the page's server is gone) and its header.
import { memo, type ReactNode, type Ref, useContext, useEffect, useEffectEvent, useImperativeHandle, useRef, useState } from "react";

import { agentOf, dimmed, directions, featureId } from "../../../shared/board";
import { designUrl, type PageMessage } from "../../../shared/design";
import { hasPage, nextVersion, type Board, type BoardDesign, type BoardFrame, type BoardScreen } from "../../../shared/mockup";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { showToast } from "../components/toast";
import { Expand, Reload, Sparkle, Warning } from "../icons";
import { daemonRun } from "../session/composer";
import { KeptHold } from "../thread/kept";
import { act, moreIdeas, stepVersion, wakePage } from "./acts";
import { setView, useBoard, useFeature, useSession, useView } from "./board";
import { connect, heightOf, pressed, stateOf } from "./bridge";
import { BuildControls, FrameStatus, VersionControls } from "./controls";
import { alreadyUpdated, leavePage, loadedPage, onPageLeft, onReload, pageName, refreshPage, resetPage, touchPage, useBlankPage } from "./page";

type LiveDesignProps = {
  session: string;
  /** `designKey`: what's kept of it. */
  id: string;
  design: BoardDesign;
  screen: BoardScreen;
  /** The Mac it's on is away: its picture. */
  offline?: boolean;
  /** What its page says, once the frame has done its own part. */
  onMessage?: (message: PageMessage) => void;
  /** Its live frame, for `under`. */
  ref?: Ref<HTMLIFrameElement | null>;
  /** Drawn over the page, in its box. */
  children?: ReactNode;
};

/** A design, live at the width it gets and as tall as its page says; its picture till then, and when it won't start. */
export function LiveDesign(props: LiveDesignProps) {
  const [tries, setTries] = useState(0);
  return <DesignPage key={`${props.design.url}:${tries}`} {...props} onAgain={() => setTries(tries + 1)} />;
}

/** How long a page has to say it's ready. */
const START_MS = 10_000;
function DesignPage({ session, id, design: { name, frame, url, shot, w, h }, screen, offline = false, onMessage, ref, children, onAgain }: LiveDesignProps & { onAgain: () => void }) {
  const address = designUrl(url, name);
  const [ready, setReady] = useState(false);
  const [broken, setBroken] = useState(false);
  const [height, setHeight] = useState(() => heightOf(address));
  // Read once: a frame's name set again would be what the page started from no more.
  const [state] = useState(() => stateOf(id));
  const hold = useContext(KeptHold);
  const el = useRef<HTMLIFrameElement>(null);
  useImperativeHandle(ref, () => el.current!, [offline]);
  const phone = screen === "phone";

  const fail = useEffectEvent((error: string) => {
    if (broken || ready) return;
    setBroken(true);
    // Rust tells its agent, once for a page.
    void daemonRun(["mockup", session, "failed", JSON.stringify({ frame, url, error })]);
  });
  const hear = useEffectEvent((message: PageMessage) => {
    if (message.type === "ready") {
      setReady(true);
      setBroken(false);
    }
    if (message.type === "error") fail(message.message);
    if (message.type === "ready" || message.type === "size") {
      // Grown by a click in it: the thread stays where it is.
      if (message.h !== height && document.activeElement === el.current) hold();
      setHeight(message.h);
    }
    // The browser scrolls the thread itself; this tells the thread it was the user.
    if (message.type === "wheel") el.current?.dispatchEvent(new WheelEvent("wheel", { deltaX: message.dx, deltaY: message.dy, ctrlKey: message.ctrl, metaKey: message.meta, bubbles: true }));
    if (message.type === "link") return void pressed().then((real) => real && onMessage?.(message));
    onMessage?.(message);
  });
  useEffect(() => {
    if (offline || !el.current) return;
    const stop = connect(id, address, el.current, (message) => hear(message));
    const late = setTimeout(() => fail("The page never started."), START_MS);
    return () => (clearTimeout(late), stop());
  }, [id, address, offline]);

  return (
    <div className="design-box relative" data-width={phone ? Math.min(w || 393, 393) : undefined} data-height={height} data-ratio={w && h ? w / h : phone ? 0.65 : 1.6}>
      {(!ready || offline) && shot && <img src={shot} alt={name} className="absolute inset-0 size-full object-cover object-top" />}
      {!offline && (
        <iframe ref={el} name={state} src={address} title={name} sandbox="allow-scripts allow-forms" className={cx("design-page relative block size-full", !phone && "rounded-panel", !ready && "opacity-0")} />
      )}
      {children}
      {broken && !offline && (
        <p role="status" className="absolute inset-x-0 bottom-4 z-20 mx-auto flex h-8.5 w-max items-center gap-2 rounded-capsule border border-border bg-card px-3.5 text-label text-muted-foreground shadow-raised">
          This design didn’t open
          <Button variant="link-blue" size="inline" onClick={onAgain}>Try again</Button>
        </p>
      )}
    </div>
  );
}

/** Whether a frame's saved page error still has a live agent fixing it. */
const fixing = (board: Board | null, frame: BoardFrame) =>
  !!frame.error &&
  (frame.state === "drawing" ||
    !!board?.agents.some((a) => a.frame === frame.id && (a.state === "working" || a.state === "waiting" || (a.state === "idle" && a.line === "Fixing a page error"))));

/** What a frame shows while its page isn't there to see: its last picture, else the quiet making look, none once its work stopped. */
const Waiting = ({ frame }: { frame: BoardFrame }) =>
  frame.shot ? <img src={frame.shot} alt="" className="frame-page" /> : frame.state !== "stopped" && frame.state !== "failed" && <div className="frame-making image-making" />;

/**
 * A frame's page: live while its server answers, else the picture last taken of it. Until the page has loaded (the first
 * time, again by itself, or after its server was gone) and shown it isn't an error, it stays hidden behind what it showed
 * before: the browser paints a page with no styles yet, one whose script threw, and its own error page, white.
 */
export function FramePage({
  frame,
  name,
  reload = 0,
  inUse = false,
  holdReset = false,
}: {
  frame: BoardFrame;
  name: string;
  reload?: number;
  inUse?: boolean;
  holdReset?: boolean;
}) {
  const session = useSession();
  const gone = useView((view) => !!view.gone[frame.id]);
  const broken = useView((view) => !!view.broken[frame.id]);
  const fixingErr = useBoard((board) => fixing(board, frame));
  const blank = useBlankPage(name);
  const [retry, setRetry] = useState(0);
  const key = `${frame.url}:${reload}:${retry}`;
  const [loaded, setLoaded] = useState("");
  const loads = useRef(0);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const inUseRef = useRef(inUse);
  inUseRef.current = inUse;
  const holdRef = useRef(holdReset);
  holdRef.current = holdReset;
  const urlRef = useRef(frame.url);
  urlRef.current = frame.url;
  const goneRef = useRef(gone);
  goneRef.current = gone;
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const seen = useRef({ url: frame.url, at: frame.at, version: frame.version, versions: frame.versions, checkedAt: Date.now() });
  const blurUnfocused = () => {
    if (!inUseRef.current && iframeRef.current && document.activeElement === iframeRef.current) {
      iframeRef.current.blur();
    }
  };
  const uncover = async () => {
    blurUnfocused();
    const load = ++loads.current;
    const said = await loadedPage(name);
    blurUnfocused();
    if (load !== loads.current) return;
    if (said?.broken) setView(session, (view) => ({ broken: { ...view.broken, [frame.id]: true } }));
    if (!said?.gone && !said?.dead) setLoaded(key);
  };
  const doReset = () => {
    if (holdRef.current || !urlRef.current || goneRef.current) return false;
    void resetPage(name, urlRef.current).then((how) => {
      if (how === "navigate") setRetry((n) => n + 1);
      else if (how === "reload") (loads.current++, setLoaded(""));
    });
    return true;
  };
  useEffect(() => onPageLeft(name, doReset), [name]);
  useEffect(() => {
    if (inUse) touchPage(name);
    else if (!holdReset) leavePage(name);
  }, [inUse, holdReset, name]);
  // Reload a live page once when its disk revision (`frame.at`) advances without hot reload updating it,
  // including while the Mockups tab sits hidden behind another tab.
  useEffect(() => {
    const was = seen.current;
    const now = Date.now();
    seen.current = { url: frame.url, at: frame.at, version: frame.version, versions: frame.versions, checkedAt: now };
    if (!frame.url || gone || frame.url !== was.url || frame.at === was.at) return;
    // A saved page has no hot reload, and a version put back may not reach one: what changed there was something else.
    const putBack = frame.version !== was.version && frame.versions === was.versions;
    if (!putBack && !frame.url.startsWith("mockup:") && alreadyUpdated(name, was.checkedAt)) return;
    if (loaded !== key) {
      setRetry((n) => n + 1);
      return;
    }
    loads.current++;
    setLoaded("");
    void refreshPage(name).then((ok) => {
      if (!ok) setRetry((n) => n + 1);
    });
  }, [name, frame.url, frame.at, gone]);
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
  if (!frame.url || gone) return <Waiting frame={frame} />;
  const hidden = loaded !== key || broken || blank || fixingErr;
  return (
    <>
      {hidden && <Waiting frame={frame} />}
      <iframe
        ref={iframeRef}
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

export const FrameView = memo(function FrameView({ id, interactive = false, offline = false }: { id: string; interactive?: boolean; offline?: boolean }) {
  const session = useSession();
  const feature = useFeature();
  const board = useBoard((each) => each);
  const f = board?.frames.find((each) => each.id === id) ?? null;
  const fid = board ? featureId(board) : (feature ?? 0);
  const color = board ? agentOf(board, id)?.color : undefined;
  const dim = dimmed(board, id);
  const canRetry = !!board && board.picked !== id;
  const fixingErr = f ? fixing(board, f) : false;
  const gone = useView((view) => !!view.gone[id]);
  const broken = useView((view) => !!view.broken[id]) || fixingErr;
  const reload = useView((view) => view.reloads[id] ?? 0);
  const full = useView((view) => view.full[fid] === id);
  const focused = useView((view) => view.focused[fid] === id);
  const pointing = useView((view) => view.tool === "point");
  const selected = useView((view) => view.selection.some((chip) => chip.frame === id));
  if (!f) return null;
  const built = f.kind === "built";
  const ready = (built ? f.state !== "drawing" : hasPage(f)) && !!(f.url || f.shot) && !broken;
  const next = nextVersion(f);
  const changing = f.state === "drawing" && !!next;
  // A kept version put back whose page didn't open.
  const unopened = !!f.good && !next;
  const live = interactive && f.state !== "drawing" && !!f.url && !gone && !broken;
  return (
    <div
      data-frame={id}
      data-x={f.x}
      data-y={f.y}
      data-w={f.w}
      data-h={f.h}
      data-group-color={color}
      className={cx("frame-wrap", built && "frame-slide", dim && !selected && "frame-dim", full && "frame-played")}
    >
      <FrameLabel frame={f} fid={fid} ready={ready} broken={broken} offline={offline} />
      <div data-live={live || undefined} className={cx("frame-box", f.url || f.shot ? "frame-live" : "frame-idle", built && !f.url && "frame-starting", changing && "frame-changing")}>
        <FramePage frame={f} name={pageName(session, id)} reload={reload} inUse={focused || full} holdReset={pointing || selected} />
        {changing && <div aria-hidden className="frame-making image-making" />}
      </div>
      {f.state === "failed" && !built && (
        <div className="frame-fail">
          <div className="flex w-80 flex-col items-center gap-3 rounded-surface border border-destructive-border bg-card p-4 text-center shadow-mockup-control">
            <Warning className="size-5 text-destructive" />
            <div className="text-sm font-medium">{next ? `Version ${next} failed` : unopened ? `Version ${f.version ?? 1} didn't open` : f.step?.startsWith("Didn't start") ? "This direction didn't start" : "This drawing failed"}</div>
            <div className="text-xs text-quiet-foreground">{next ? `Version ${f.version ?? 1} is kept.` : unopened ? "Show another version, or draw it again." : "What's drawn so far stays."}</div>
            <div className="flex items-center gap-2" onPointerDown={(e) => e.stopPropagation()}>
              {canRetry && (
                <Button size="sm" variant="secondary" disabled={offline} onClick={() => act(session, { verb: "retry", frame: id })}>
                  <Reload />
                  Retry
                </Button>
              )}
              {next && !f.worktreeGone && (
                <Button size="sm" variant="secondary" disabled={offline} onClick={() => void stepVersion(session, id, f.version ?? 1)}>
                  Show version {f.version ?? 1}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

function FrameLabel({ frame: f, fid, ready, broken, offline }: { frame: BoardFrame; fid: number; ready: boolean; broken: boolean; offline: boolean }) {
  const session = useSession();
  const board = useBoard((each) => each);
  const gone = useView((view) => !!view.gone[f.id]);
  const ideasPending = useView((view) => !!view.ideasPending[fid]);
  const [waking, setWaking] = useState(false);

  const wake = async () => {
    setWaking(true);
    const why = await wakePage(session, f.id);
    setWaking(false);
    if (why) showToast(why, { tone: "error" });
  };

  const built = f.kind === "built";
  const dirs = board ? directions(board) : [];
  const showMoreIdeas = !built && f.state !== "drawing" && board?.picked !== f.id && dirs.at(-1)?.id === f.id;
  const openFull = () => setView(session, (view) => ({ full: { ...view.full, [fid]: f.id } }));

  return (
    <div className="frame-label" onPointerDown={(e) => e.stopPropagation()}>
      <div className="frame-row">
        <span className="frame-name text-label font-medium text-foreground">{f.name}</span>
        <VersionControls frame={f} offline={offline} />
        {(built || f.state !== "failed") && <FrameStatus frame={f} />}
        {!built && f.state === "stopped" && (
          <button type="button" disabled={offline} className="frame-btn frame-continue cursor-pointer disabled:cursor-not-allowed disabled:opacity-disabled" onClick={() => act(session, { verb: "continue", frame: f.id })}>
            Continue
          </button>
        )}
        <span className="frame-spacer flex-1" />
        {showMoreIdeas && (
          <button
            type="button"
            title="More ideas"
            aria-label="More ideas"
            disabled={offline || ideasPending}
            onClick={() => void moreIdeas(session, fid)}
            className="frame-btn frame-ideas cursor-pointer disabled:cursor-not-allowed disabled:opacity-disabled"
          >
            <Sparkle className="size-3" />
            <span className="frame-word">{ideasPending ? "Adding ideas…" : "More ideas"}</span>
          </button>
        )}
        {gone && f.url && (
          <button type="button" className="frame-btn frame-reload cursor-pointer" title="Its page's server stopped: start it again" disabled={waking || offline} onClick={() => void wake()}>
            <Reload className="size-3" />
            <span className="frame-word">{waking ? "Starting…" : "Reload"}</span>
          </button>
        )}
        {ready && (
          <button type="button" className="frame-btn frame-play frame-expand cursor-pointer" title="Full screen" aria-label={`Full screen ${f.name}`} onClick={openFull}>
            <Expand className="size-3.5" />
          </button>
        )}
        <BuildControls frame={f} broken={broken} offline={offline} />
      </div>
    </div>
  );
}
