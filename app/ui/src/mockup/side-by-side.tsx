// The Mockups tab: an app area's newest designs on an endless canvas, live, its build beside the one it came from, with
// the chat's composer and the canvas's tools over them.
import { type PointerEvent as ReactPointerEvent, type ReactNode, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { featureId, frameWork, frameWords } from "../../../shared/board";
import type { CanvasKey, PageMessage } from "../../../shared/design";
import { type Board, type BoardDesign, type BoardFrame, designOf, directionsOf, doingTo, drawingOf, drawnAt, isDraft, isDrawn, lastRound, roundOf, roundsOf, shownOf, versionOf } from "../../../shared/mockup";
import { Button } from "../components/button";
import { inField } from "../components/composer/decision-parts";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { DrawBoundary } from "../components/thread/error-state";
import { useDaemonStatus, useThreadStatus } from "../daemon";
import { Comment, Expand, ExternalLink, Grid, HandRaised, Minus, Plus, SidebarSpinner } from "../icons";
import { MiniChat } from "../session/minichat";
import { ChatHost } from "../shell/tab-views";
import { pressOf } from "../shortcuts";
import { act, answers, seeInApp } from "./acts";
import { setView, useBoardOf, useViewOf } from "./board";
import { designKey, look, type Played, setKey, show, useLook, useShowing } from "./bridge";
import { AskLink, Pins, Stage, useDrawer } from "./card";
import { BuildButton, CopyDesign, PlayDesign } from "./controls";
import { atHome, attach, bring, cam, detach, dragBy, fitTo, hold, letGo, onCam, panBy, zoomBy, zoomTo100 } from "./engine";
import { LiveDesign } from "./frame";
import { keepFocus, PlayBar, RoundPicker } from "./over";

type Props = { session: string; feature?: number; active: boolean };

export const MockupsTab = (props: Props) => (
  <DrawBoundary key={`${props.session}:${props.feature ?? ""}`} summary="This board couldn’t be shown" className="mx-auto min-h-0 w-full max-w-reading flex-1 px-6 pt-8">
    <SideBySide {...props} />
  </DrawBoundary>
);

/** Drawn before a design had a page of its own: its address was a server's, long gone. */
const old = (design: { url: string }) => /^https?:/i.test(design.url);
/** Whether there's anything to see of it: its page, or its picture. */
const canSee = (each: ReturnType<typeof drawingOf>[number]) => !!each.frame && ((!!each.url && !old(each)) || !!each.shot);

function SideBySide({ session, feature, active }: Props) {
  const board = useBoardOf(session, (each) => each, feature);
  const offline = useDaemonStatus().daemon === null;
  const status = useThreadStatus();
  const host = useContext(ChatHost);
  const open = useViewOf(session, (view) => view.chat);
  const chat = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const [tool, setTool] = useState<"hand" | "comment" | null>(null);
  const commenting = tool === "comment" && !offline;
  const [link, setLink] = useState<string | null>(null);

  const fid = board ? featureId(board) : (feature ?? 0);
  // The newest round, unless the user chose an older one or plays a design of it.
  const looked = useLook(session, fid);
  const played = looked?.play;
  const rounds = roundsOf(board), last = lastRound(board);
  const round = [played?.round, looked?.round].find((each) => each && rounds.includes(each)) ?? last;
  const lookAt = (next: number, play?: Played) => look(session, fid, { round: next === last ? undefined : next, play });
  const set = setKey(session, fid, versionOf(board, round));
  const showing = useShowing(set);
  const all = directionsOf(board);
  const drawn = directionsOf(board, round);
  const drawer = board?.agents.find((agent) => agent.role === "designer" && (agent.state === "working" || agent.state === "waiting"));
  const limit = drawer?.state === "waiting" ? drawer.line : undefined;
  const { step, still } = useDrawer({ worker: drawer?.id, held: limit });
  // While the set is drawn, those that work already are in it, to use and comment on; the rest have their places.
  const going = isDrawn(board, round);
  const designs: ReturnType<typeof drawingOf> = board && going ? drawingOf(board, [], step) : drawn.map(designOf);
  const doing = going ? drawnAt(designs, step) : -1;
  const at = shownOf(designs, showing, going);
  const design = designs[at];
  // Its build stays beside it while it's drawn again.
  const picked = all.find((frame) => frame.id === board?.picked);
  const built = picked ? board?.frames.findLast((frame) => frame.kind === "built") : undefined;
  const beside = built && picked && roundOf(picked) === round ? designs.findIndex((each) => each.name === picked.name) : -1;
  // Nothing to see yet: the place they come to, as in the chat.
  const stage = ((!!drawer && round === last) || going) && !designs.some((each) => each.frame && (each.url || each.shot));
  const some = !!design && !stage;
  // One played has the whole tab, in its place on the canvas, so its page goes on as it is. By name, a draft just shown.
  const byFrame = played ? designs.findIndex((each) => each.frame === played.frame) : -1;
  const asked = !played || !some || played.round !== round ? -1 : byFrame < 0 ? designs.findIndex((each) => each.name === played.name) : byFrame;
  const play = asked >= 0 && canSee(designs[asked]!) ? asked : -1;
  const playing = play >= 0;
  const { pane, world, fit, used, setSpace, held, dragging, ...drag } = useCanvas(active && some && !playing, `${session}:${fid}${round > 1 ? `:${round}` : ""}`, `${set}:${designs.length}:${beside >= 0 && built?.id}`, tool);

  // Each old design gets its page as its set is opened, one at a time; its picture shows till then, and if it can't have one.
  const renew = useEffectEvent(async (over: () => boolean) => {
    for (const frame of all.filter(old)) if (!over()) await answers(session, frame);
  });
  const reach = active && !offline && all.some(old);
  useEffect(() => {
    if (!reach) return;
    let over = false;
    void renew(() => over);
    return () => void (over = true);
  }, [reach, session, fid]);

  // The session's one chat moves in over its tab while that's in front.
  useLayoutEffect(() => (active && host && chat.current ? host(chat.current) : undefined), [active, host]);

  // One chosen with the pointer is under it already; from the keys, the menu or the chat's card it may be out of view.
  const spotOf = (index: number) => `${round}:${index}`;
  const spot = spotOf(at);
  /** Null as the user turns to another round: that one is as they left it. */
  const seenAt = useRef<string | null>(spot);
  const go = (next: number) => designs.length && show(set, designs[(next + designs.length) % designs.length]!.name);
  const point = (next: number) => {
    if (designs[next]?.name === showing) return;
    seenAt.current = spotOf(next);
    go(next);
  };
  useEffect(() => {
    if (!active || playing || seenAt.current === spot) return;
    const turned = seenAt.current === null;
    seenAt.current = spot;
    const el = turned ? null : world.current?.querySelector<HTMLElement>("[aria-current]");
    if (el) bring({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
  }, [spot, active, playing, world]);

  const start = (each: BoardDesign) => (show(set, each.name), lookAt(round, { round, frame: each.frame, name: each.name }));
  const others = designs.flatMap((each, index) => (canSee(each) ? [index] : []));
  const turn = (by: number) => start(designs[others[(others.indexOf(play) + by + others.length) % others.length]!] as BoardDesign);
  const stop = () => {
    show(set, designs[play]!.name);
    lookAt(round);
    root.current?.focus({ preventScroll: true });
  };
  useEffect(() => void (playing && active && (setTool(null), root.current?.focus({ preventScroll: true }))), [playing, active]);
  // Its design is gone.
  const lost = !!board && !!played && !playing;
  useEffect(() => void (lost && lookAt(round)), [lost]);

  const toggle = (next: "hand" | "comment") => setTool(tool === next ? null : next);
  /** The canvas's own keys, from the tab or from a design's page. */
  const press = ({ key, code, cmd, shift }: CanvasKey) => {
    if (cmd && code === "Digit0") zoomTo100();
    else if (cmd && (key === "=" || key === "+")) zoomBy(1.25);
    else if (cmd && (key === "-" || key === "_")) zoomBy(1 / 1.25);
    else if (cmd) return false;
    else if (shift && code === "Digit1") fit();
    else if (shift) return false;
    else if (key.toLowerCase() === "h") toggle("hand");
    else if (key.toLowerCase() === "c" && !offline) toggle("comment");
    else return false;
    return true;
  };
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target as Element;
    const page = root.current?.closest("[role=tabpanel]");
    if (!page || page.closest("[inert]") || event.defaultPrevented || event.altKey) return;
    const cmd = event.metaKey || event.ctrlKey;
    const arrow = !cmd && !event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight");
    if (playing && !arrow) return;
    if (!cmd && ((target !== document.body && !page.contains(target)) || inField(target) || target.closest("[role=menu], [role=dialog], [data-minichat]"))) return;
    if (!cmd && event.code === "Space") {
      // A button the keyboard is on takes it.
      if (target.closest("button:focus-visible")) return;
      setSpace(true);
    } else if (arrow) playing ? turn(event.key === "ArrowLeft" ? -1 : 1) : go(at + (event.key === "ArrowLeft" ? -1 : 1));
    else if (!press({ key: event.key, code: event.code, cmd, shift: event.shiftKey })) return;
    event.preventDefault();
  });
  useEffect(() => {
    if (!active || !some) return;
    const key = (event: KeyboardEvent) => onKey(event);
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [active, some]);

  const hear = (index: number, message: PageMessage) => {
    if (message.type === "link") setLink(message.url);
    // Played, its page is only used: the canvas keeps still.
    if (playing) {
      if (message.type !== "key") return;
      if (message.key === "Escape") return stop();
      turn(message.key === "ArrowLeft" ? -1 : 1);
      // The page left behind would keep the keyboard.
      return root.current?.focus({ preventScroll: true });
    }
    if (message.type === "pan") {
      // The page tells screen pixels: the app's own zoom makes them fewer here.
      const shrink = innerWidth / (outerWidth || innerWidth);
      if (message.end) letGo();
      else dragBy(message.dx * shrink, message.dy * shrink);
    }
    if (message.type === "focus") {
      hold();
      used.current = true;
      point(index);
    }
    if (message.type === "press") press(message);
    if (message.type === "hand") setSpace(message.down);
    // The next key, or Space let go, is the tab's.
    if (message.type === "key" || (message.type === "hand" && message.down)) root.current?.focus({ preventScroll: true });
    if (message.type !== "key") return;
    if (message.key === "Escape") setTool(null);
    else go(index + (message.key === "ArrowLeft" ? -1 : 1));
  };

  return (
    <div ref={root} data-room="" tabIndex={-1} data-slot="design-side" data-feature={fid} data-title={board?.title ?? ""} data-frame={design?.frame ?? ""} data-name={design?.name ?? ""} className="absolute inset-0 overflow-clip bg-mockup-stage outline-none">
      {/* Its build runs on while a round with nothing to see yet is looked at. */}
      {board && (some || built) && (
        <div ref={pane} {...drag} className={cx("board-stage absolute inset-x-0 bottom-0 select-none", playing ? "top-11 z-30 bg-mockup-stage" : "top-0", !some && "invisible", dragging ? "cursor-grabbing" : held && "cursor-grab")}>
          <div ref={world} data-play={playing || undefined} className={cx("board-world", (held || dragging) && "pointer-events-none")}>
            {some && designs.map((each, index) => {
              const frame = drawn.find(({ id }) => id === each.frame);
              const page = each.frame ? each : undefined;
              const on = index === at;
              const live = !!page?.url && !old(page);
              const seen = canSee(each);
              // Its name, which a draft keeps as it's shown, so its page isn't loaded again. An old set can have one twice.
              const key = designs.findIndex(({ name }) => name === each.name) === index || !each.frame ? each.name : each.frame;
              const does = going && doingTo(each, index === doing, step);
              const says = does ? <Says words={still ?? does} works={!still} /> : frame && <Words board={board} frame={frame} />;
              // In a list of its own: a page is loaded again where React moves it.
              return [
                <section key={`${round}:${key}`} aria-label={each.name} aria-current={on || undefined} data-order={index} data-playing={index === play ? (board.screen ?? "desktop") : undefined} data-width={widthOf(board, page ?? {})} className="design-place" onPointerDownCapture={() => point(index)}>
                  <Head name={each.name} says={seen ? says : null} on={on} onClick={() => point(index)}>
                    {page && <span className="frame-copy"><CopyDesign shot={page.shot} /></span>}
                    {page && <span className="frame-play"><PlayDesign disabled={!seen} onClick={() => start(page)} /></span>}
                    {page && <span className="frame-build"><BuildButton session={session} board={board} design={page} disabled={offline || !seen || isDraft(board, page.frame)} /></span>}
                  </Head>
                  {page && seen ? (
                    <LiveDesign
                      ref={(el) => void (el ? frames.current.set(key, el) : frames.current.delete(key))}
                      session={session}
                      id={designKey(session, fid, each.name, round)}
                      design={page}
                      screen={board.screen ?? "desktop"}
                      offline={offline || !live}
                      playing={index === play}
                      onMessage={(message) => hear(index, message)}
                    >
                      {!playing && <Pins session={session} board={board} design={page} live={() => frames.current.get(key) ?? null} commenting={commenting} active={on} onDone={() => setTool(null)} />}
                    </LiveDesign>
                  ) : (
                    <Empty board={board} frame={frame}>{says}</Empty>
                  )}
                </section>,
              ];
            })}
            {built && picked && <Built key={built.id} at={beside} session={session} board={board} frame={built} design={designOf(picked)} active={active} offline={offline} />}
          </div>
        </div>
      )}
      {!(board && some) && (
        <div className="absolute inset-0 flex items-center justify-center px-7 pb-32">
          {stage ? (
            <div className="w-full max-w-reading"><Stage screen={board?.screen ?? "desktop"} names={board?.stage?.names ?? designs.map((each) => each.name)} worker={drawer?.id} board={board ?? undefined} held={limit} /></div>
          ) : !board && status === `${session}\0loading` ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><SidebarSpinner className="size-4 motion-safe:animate-row-spin" />Loading mockups…</p>
          ) : !board && (status === `${session}\0error` || status === `${session}\0missing`) ? (
            <EmptyState variant="centered" icon={Grid} title="Couldn’t load mockups" detail="Try again once Brigadier reconnects." />
          ) : (
            <EmptyState variant="centered" icon={Grid} title="No mockups yet" detail="Ask in the chat to draw a screen, and it will appear here." />
          )}
        </div>
      )}
      {some && !playing && <ZoomPill onFit={fit} />}
      {rounds.length > 1 && !playing && <RoundPicker rounds={rounds} round={round} drawing={still ? undefined : rounds.find((each) => isDrawn(board, each))} onChange={(next) => next !== round && ((seenAt.current = null), lookAt(next))} />}
      {playing && <PlayBar name={designs[play]!.name} round={rounds.length > 1 ? round : undefined} onStep={others.length > 1 ? turn : undefined} onClose={stop} />}
      <div className="contents" inert={playing}>
        <MiniChat
          session={session}
          active={active}
          open={open}
          onOpenChange={(next) => setView(session, { chat: next })}
          bodyRef={chat}
          onEscapeBefore={() => (playing ? (stop(), true) : tool !== null && (setTool(null), true))}
          onFoldReply={() => setView(session, { reading: null })}
          tools={some && (
            <>
              <Tool label="Hand" press="H" on={tool === "hand"} onClick={() => toggle("hand")}><HandRaised /></Tool>
              <Tool label="Comment" press="C" on={commenting} disabled={offline} onClick={() => toggle("comment")}><Comment /></Tool>
            </>
          )}
        />
      </div>
      <AskLink session={session} link={link} onDone={() => setLink(null)} />
    </div>
  );
}

/** How wide a design is at real size; a build is as wide as what it was built from. */
const widthOf = (board: Board, frame: { w?: number }) => (board.screen === "phone" ? Math.min(frame.w || 393, 393) : frame.w || 1440);

/** What's being done to a design or a build, or how that ended; nothing once it's ready. */
const Words = ({ board, frame }: { board: Board; frame: BoardFrame }) => {
  const words = frameWords(board, frame);
  return words && <Says words={words} works={frameWork(board, frame) === "working"} />;
};

const Says = ({ words, works }: { words: string; works: boolean }) => (
  <span role="status" title={words} className={cx("frame-status truncate text-muted-foreground", works && "shimmer")} data-shimmer={works ? "" : undefined}>{words}</span>
);

/** Over a design, at the screen's size whatever the zoom: its name, what's being done to it, and what to do with it. */
const Head = ({ name, says, on = false, onClick, children }: { name: string; says: ReactNode; on?: boolean; onClick?: () => void; children?: ReactNode }) => (
  <div className="frame-label">
    <div className="frame-row">
      <button type="button" aria-pressed={on} onClick={onClick} className="frame-name cursor-pointer rounded-control font-medium transition-colors focus-visible:focus-ring">{name}</button>
      {says}
      <span className="min-w-0 flex-1" />
      {children}
    </div>
  </div>
);

const Tool = ({ label, press, on, disabled, onClick, children }: { label: string; press: string; on: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) => (
  <button type="button" aria-label={label} aria-pressed={on} title={`${label}  ${press}`} disabled={disabled} onMouseDown={keepFocus} onClick={onClick} className={cx("tool-btn cursor-pointer focus-visible:focus-ring disabled:opacity-disabled", on && "tool-on")}>{children}</button>
);

function ZoomPill({ onFit }: { onFit: () => void }) {
  const percent = useSyncExternalStore(onCam, () => Math.round(cam.z * 100));
  return (
    <div onMouseDown={keepFocus} className="canvas-chrome end-3 bottom-3 flex items-center gap-0.5 p-1 text-xs">
      <button type="button" className="tool-btn size-7 cursor-pointer focus-visible:focus-ring" aria-label="Zoom out" title={`Zoom out  ${pressOf("CmdOrCtrl+-")}`} onClick={() => zoomBy(1 / 1.25)}><Minus /></button>
      <button type="button" className="w-11 cursor-pointer rounded-control text-center text-muted-foreground tabular-nums hover:text-foreground focus-visible:focus-ring" title={`100%  ${pressOf("CmdOrCtrl+0")}`} onClick={zoomTo100}>{percent}%</button>
      <button type="button" className="tool-btn size-7 cursor-pointer focus-visible:focus-ring" aria-label="Zoom in" title={`Zoom in  ${pressOf("CmdOrCtrl+=")}`} onClick={() => zoomBy(1.25)}><Plus /></button>
      <span className="mx-0.5 h-4 w-px bg-divider" />
      <button type="button" className="tool-btn size-7 cursor-pointer focus-visible:focus-ring" aria-label="Fit" title={`Fit  ${pressOf("Shift+1")}`} onClick={onFit}><Expand /></button>
    </div>
  );
}

/** The place of a design or a build with nothing to show yet, or that never got there. */
const Empty = ({ board, frame, children }: { board: Board; frame?: BoardFrame; children: ReactNode }) => (
  <div className="design-box flex items-center justify-center rounded-surface border border-border bg-card px-4" data-ratio={frame?.w && frame.h ? frame.w / frame.h : board.screen === "phone" ? 0.65 : 1.6}>
    {children}
  </div>
);

/** The app as built from a design, beside it, the one `at` on the canvas, or out of sight where that isn't there: live at its own address, its picture till that's up and once its server stops. */
function Built({ at, session, board, frame, design, active, offline }: { at: number; session: string; board: Board; frame: BoardFrame; design: BoardDesign; active: boolean; offline: boolean }) {
  const [loaded, setLoaded] = useState("");
  const web = !offline && frame.state === "ready" && /^https?:/i.test(frame.url);
  // Asked again each time its page loads: one that reloads after its server went is the browser's own error page.
  const [up, setUp] = useState<boolean | null>(null);
  const [loads, setLoads] = useState(0);
  useEffect(() => {
    if (!web || !active) return;
    let over = false;
    void answers(session, frame).then((yes) => over || (setUp(yes), yes || setLoaded("")));
    return () => void (over = true);
  }, [web, active, session, frame.id, frame.url, frame.at, loads]);
  const live = web && up === true;
  const asleep = web && up === false;
  const [starting, setStarting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  // Its page tells the canvas nothing, so it has the pointer only from a click in it till the pointer leaves.
  const [inside, setInside] = useState(false);
  const start = () => {
    setStarting(true);
    void act(session, { verb: "wake", frame: frame.id, start: true }).then((yes) => (setStarting(false), yes && setUp(true)));
  };
  const retry = () => {
    setRetrying(true);
    void act(session, { verb: "build", frame: design.frame }).finally(() => setRetrying(false));
  };
  const shot = frame.shot;
  const failed = frame.state === "failed";
  return (
    <section aria-label={`${design.name}, built`} data-order={at} data-away={at < 0 || undefined} data-width={widthOf(board, frame)} className="design-place animate-fade-in" onPointerLeave={() => setInside(false)}>
      <Head name={design.name} says={!live && !shot ? null : frame.state === "ready" && !frameWork(board, frame) ? <span className="frame-status truncate text-muted-foreground">{asleep ? "Not running" : "Built"}</span> : <Words board={board} frame={frame} />}>
        {asleep && <Button variant="link-blue" size="inline" className="frame-link" disabled={starting} onClick={start}>{starting ? "Starting…" : "Start it again"}</Button>}
        {frame.state === "ready" && !asleep && <Button variant="link-blue" size="inline" className="frame-link" onClick={() => void seeInApp(session, frame)}>See it in your app<ExternalLink className="size-icon-xs" /></Button>}
        {failed && <Button variant="link-blue" size="inline" className="frame-link" disabled={offline || retrying} onClick={retry}>{retrying ? "Starting…" : "Try again"}</Button>}
      </Head>
      {live || shot ? (
        <div className="design-box relative overflow-clip rounded-surface" data-height={frame.h || undefined} data-ratio={1.6} onClick={() => setInside(true)}>
          {shot && !(live && loaded === frame.url) && <img src={shot} alt={`${design.name}, built`} className="absolute inset-0 size-full object-cover object-top" />}
          {live && <iframe key={frame.url} src={frame.url} title={`${design.name}, built`} sandbox="allow-scripts allow-forms allow-same-origin" onLoad={() => (setLoaded(frame.url), setLoads((n) => n + 1))} className={cx("design-page relative block", loaded !== frame.url && "opacity-0", !inside && "pointer-events-none")} />}
        </div>
      ) : (
        <Empty board={board} frame={frame}><Words board={board} frame={frame} /></Empty>
      )}
    </section>
  );
}

/** Pointer travel before a press becomes a drag, ignoring click jitter. */
const DRAG_PX = 5;
/** Room over the designs for their headers. */
const HEAD = 56;

/** The canvas under the designs: the engine's stage and world, and what moves them. `what` is what's on it. */
function useCanvas(on: boolean, canvas: string, what: string, tool: "hand" | "comment" | null) {
  const pane = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState(false);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  // Used since the last fit: a design that grows from a click in it stays where it is.
  const used = useRef(false);
  const held = space || tool === "hand";

  const fit = (dur?: number) => {
    used.current = false;
    const { offsetWidth: w, offsetHeight: h } = world.current!;
    const rounds = pane.current!.parentElement!.querySelector<HTMLElement>("[data-rounds]");
    fitTo({ x: 0, y: -HEAD, w, h: h + HEAD }, dur, rounds ? rounds.offsetLeft + rounds.offsetWidth : 0);
  };
  const refit = useEffectEvent(() => atHome() && fit(0));

  // Only the shown area's canvas has the camera.
  useLayoutEffect(() => {
    const el = pane.current;
    if (!on || !el || !world.current) return;
    attach(canvas, el, world.current);
    refit();
    const sizes = new ResizeObserver((entries) => (used.current && entries.every((entry) => entry.target !== el)) || refit());
    sizes.observe(el);
    sizes.observe(world.current);
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : 1;
      const { left, top } = el.getBoundingClientRect();
      // A pinch, as the browser tells it.
      if (event.ctrlKey || event.metaKey) zoomBy(Math.exp((-event.deltaY * unit) / 100), event.clientX - left, event.clientY - top);
      else panBy(-event.deltaX * unit, -event.deltaY * unit);
    };
    const release = (event: KeyboardEvent) => event.code === "Space" && setSpace(false);
    const blur = () => setSpace(false);
    el.addEventListener("wheel", wheel, { passive: false });
    addEventListener("keyup", release);
    addEventListener("blur", blur);
    return () => {
      sizes.disconnect();
      el.removeEventListener("wheel", wheel);
      removeEventListener("keyup", release);
      removeEventListener("blur", blur);
      blur();
      detach(canvas);
    };
  }, [on, canvas]);
  // Another set, or a build beside it, fits too while the user hasn't moved.
  useLayoutEffect(() => void (on && refit()), [on, what]);

  const end = (thrown: boolean) => {
    if (thrown && drag.current?.moved) letGo();
    drag.current = null;
    setDragging(false);
  };
  return {
    pane, world, fit: () => fit(), used, setSpace, held, dragging,
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      const at = event.target as Element;
      if (event.button > 1) return;
      hold();
      drag.current = null;
      // A press on a design to comment on it is its own.
      if (event.button === 0 && !held && at.closest(tool === "comment" ? "button, .design-box" : "button, .design-beside")) return;
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      const from = drag.current;
      if (from?.id !== event.pointerId) return;
      if (!event.buttons || !on) return end(false);
      const dx = event.clientX - from.x, dy = event.clientY - from.y;
      if (!from.moved && Math.hypot(dx, dy) < DRAG_PX) return;
      // Only now, or a click would be the canvas's and not what's under it.
      if (!from.moved) event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id: from.id, x: event.clientX, y: event.clientY, moved: true };
      setDragging(true);
      dragBy(dx, dy);
    },
    onLostPointerCapture: () => end(true),
  };
}
