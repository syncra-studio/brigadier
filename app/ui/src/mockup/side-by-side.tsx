// The Mockups tab: one round of an app area's designs on an endless canvas, live, its build beside the one it came from,
// with the chat's composer and the canvas's tools over them. Only the round looked at is loaded.
import { type ReactNode, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { featureId, frameWork, frameWords } from "../../../shared/board";
import type { CanvasKey, PageMessage } from "../../../shared/design";
import { type Board, type BoardDesign, type BoardFrame, designOf, directionsOf, isDraft, isDrawn, lastRound, roundOf } from "../../../shared/mockup";
import { isDone, newsOf, type RoundDesign, roundDesigns, roundsShown, stillOf, takesComments } from "../../../shared/rounds";
import { Button } from "../components/button";
import { inField } from "../components/composer/decision-parts";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { DrawBoundary } from "../components/thread/error-state";
import { useDaemonStatus, useThreadStatus } from "../daemon";
import { ArrowRight, Expand, ExternalLink, Grid, Minus, Plus, SidebarSpinner } from "../icons";
import { useChips } from "../panel/chips";
import { MiniChat } from "../session/minichat";
import { raiseMinichat } from "../session/minichat-place";
import { ChatHost } from "../shell/tab-views";
import { pressOf } from "../shortcuts";
import { act, answers, seeBoard, seeInApp } from "./acts";
import { useBoardOf } from "./board";
import { designKey, look, type Played, setKey, show, useLook, useShowing } from "./bridge";
import { useCanvas } from "./canvas";
import { AskLink, Pins } from "./card";
import { BuildButton, CopyDesign, PlayDesign } from "./controls";
import { bring, cam, dragBy, hold, letGo, onCam, zoomBy, zoomTo100 } from "./engine";
import { LiveDesign } from "./frame";
import { canSee, CommentTool, keepFocus, NOT_YET, old, PlayTools, RoundPicker } from "./over";
import { goOn, isBusy, openRound, Over, useRoundDesigns } from "./round-cards";

type Props = { session: string; feature?: number; active: boolean };

export const MockupsTab = (props: Props) => (
  <DrawBoundary key={`${props.session}:${props.feature ?? ""}`} summary="This board couldn’t be shown" className="mx-auto min-h-0 w-full max-w-reading flex-1 px-6 pt-8">
    <SideBySide {...props} />
  </DrawBoundary>
);

/** The zoom's own room at the tab's foot. */
const ZOOM = 176;

function SideBySide({ session, feature, active }: Props) {
  const board = useBoardOf(session, (each) => each, feature);
  const offline = useDaemonStatus().daemon === null;
  const status = useThreadStatus();
  const host = useContext(ChatHost);
  const chat = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const [pinning, setPinning] = useState(false);
  const [link, setLink] = useState<string | null>(null);

  const fid = board ? featureId(board) : (feature ?? 0);
  // The newest round, unless the user chose an older one since it began or plays a design of it.
  const looked = useLook(session, fid);
  const played = looked?.play;
  const rounds = roundsShown(board), last = lastRound(board);
  const chose = looked?.newest === last && looked.round && rounds.includes(looked.round) ? looked.round : last;
  const round = played && rounds.includes(played.round) ? played.round : chose;
  const lookAt = (next: number, play?: Played) => look(session, fid, { round: next, newest: last, play });
  const set = setKey(session, fid, round);
  const showing = useShowing(set);
  const drawn = directionsOf(board, round);
  const designs = useRoundDesigns(board, round);
  const at = Math.max(0, designs.findIndex(({ frame }) => frame.name === showing));
  const chosen = designs[at]?.frame;
  const some = designs.length > 0;
  const phone = board?.screen === "phone";
  const next = board ? goOn(session, board, round, designs) : undefined;
  // Its build stays beside it.
  const picked = designs.find(({ frame }) => frame.id === board?.picked)?.frame;
  const built = picked && board?.frames.findLast((frame) => frame.kind === "built");
  // One played has the whole tab, in its place on the canvas, so its page goes on as it is.
  const asked = played?.round === round ? designs.findIndex(({ frame }) => frame.id === played.frame) : -1;
  const play = asked >= 0 && canSee(designs[asked]!.frame) ? asked : -1;
  const playing = play >= 0;
  const finished = !!board && (playing ? [designs[play]!] : designs).some((each) => takesComments(board, each) && canSee(each.frame));
  const commenting = pinning && finished && !offline;
  useEffect(() => void (finished || setPinning(false)), [finished]);
  const places = designs.length + (built ? 1 : 0), coming = designs.some(({ frame }) => !canSee(frame));
  const { pane, world, cols, row, fit, used, setSpace, held, dragging, ...drag } = useCanvas(active && some && !playing, `${session}:${fid}${round > 1 ? `:${round}` : ""}`, `${set}:${designs.length}:${built?.id}:${coming}`, places, phone ? { w: 393, h: 852 } : { w: 1440, h: 900 }, coming, commenting);

  // What there is news of is looked at.
  const news = board?.unseen ? (newsOf(board)?.round ?? (picked ? round : last)) : undefined;
  useEffect(() => void (active && news === round && seeBoard(session, fid)), [active, news, round, session, fid]);

  // Each old design gets its page as its set is opened, one at a time; its picture shows till then, and if it can't have one.
  const renew = useEffectEvent(async (over: () => boolean) => {
    for (const frame of drawn.filter(old)) if (!over()) await answers(session, frame);
  });
  const reach = active && !offline && drawn.some(old);
  useEffect(() => {
    if (!reach) return;
    let over = false;
    void renew(() => over);
    return () => void (over = true);
  }, [reach, session, fid, round]);

  // The session's one chat moves in over its tab while that's in front.
  useLayoutEffect(() => (active && host && chat.current ? host(chat.current) : undefined), [active, host]);

  // One chosen with the pointer is under it already; from the keys, the menu or the chat's card it may be out of view.
  const spotOf = (index: number) => `${round}:${index}`;
  const spot = spotOf(at);
  /** Null as the user turns to another round: that one is as they left it. */
  const seenAt = useRef<string | null>(spot);
  const go = (next: number) => designs.length && show(set, designs[(next + designs.length) % designs.length]!.frame.name);
  const point = (next: number) => {
    if (designs[next]?.frame.name === showing) return;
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

  // Playing starts and ends in its place on the canvas: it grows out of it, and goes back in.
  const boxOf = (index: number) => world.current?.querySelector(`[data-order="${index}"] > .design-box`);
  const flies = useRef<{ index: number; from: DOMRect } | null>(null);
  const flyFrom = (index: number) => {
    const from = boxOf(index)?.getBoundingClientRect();
    flies.current = from ? { index, from } : null;
  };
  useLayoutEffect(() => {
    const { index, from } = flies.current ?? {};
    flies.current = null;
    const box = index !== undefined && boxOf(index);
    if (!box || !from?.width || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const to = box.getBoundingClientRect();
    const scale = from.width / to.width, zoom = to.width / (box as HTMLElement).offsetWidth;
    const cut = Math.max(0, (to.height - from.height / scale) / zoom);
    box.animate(
      [
        { transformOrigin: "0 0", transform: `translate(${(from.left - to.left) / zoom}px, ${(from.top - to.top) / zoom}px) scale(${scale})`, clipPath: `inset(0 0 ${cut}px 0)` },
        { transformOrigin: "0 0", transform: "none", clipPath: "inset(0)" },
      ],
      { duration: playing ? 320 : 240, easing: "cubic-bezier(.22,1,.36,1)" },
    );
  }, [playing]);

  const start = ({ id, name }: BoardFrame, of = round) => (show(setKey(session, fid, of), name), lookAt(of, { round: of, frame: id, name }));
  const others = designs.flatMap(({ frame }, index) => (canSee(frame) ? [index] : []));
  const turn = (by: number) => {
    start(designs[others[(others.indexOf(play) + by + others.length) % others.length]!]!.frame);
    // The page left behind would keep the keyboard.
    if (document.activeElement?.tagName === "IFRAME") root.current?.focus({ preventScroll: true });
  };
  const stop = () => {
    // Back to all of them: the newest round's, if one began meanwhile.
    if (chose === round) flyFrom(play);
    setPinning(false);
    show(set, designs[play]!.frame.name);
    lookAt(chose);
    root.current?.focus({ preventScroll: true });
  };
  useEffect(() => void (playing && active && (setPinning(false), root.current?.focus({ preventScroll: true }))), [playing, active]);
  // Its design is gone.
  const lost = !!board && !!played && !playing;
  useEffect(() => void (lost && lookAt(chose)), [lost]);
  // The round that took the one played further has it ready.
  const newer = playing && designs[play]!.later ? roundDesigns(board!, designs[play]!.later!).find((each) => each.frame.from === designs[play]!.frame.id && isDone(each) && canSee(each.frame))?.frame : undefined;

  // A comment waits in the message box: it's brought up to be sent.
  const over = playing ? "play" : "canvas";
  const waiting = useChips(session).filter(({ kind }) => kind === "design").length;
  const waited = useRef(waiting);
  useEffect(() => {
    if (active && waiting > waited.current) raiseMinichat(over);
    waited.current = waiting;
  }, [waiting, active, over]);

  const comment = () => setPinning(!commenting);
  /** The canvas's own keys, from the tab or from a design's page. */
  const press = ({ key, code, cmd, shift }: CanvasKey) => {
    if (cmd && code === "Digit0") zoomTo100();
    else if (cmd && (key === "=" || key === "+")) zoomBy(1.25);
    else if (cmd && (key === "-" || key === "_")) zoomBy(1 / 1.25);
    else if (cmd) return false;
    else if (shift && code === "Digit1") fit();
    else if (shift) return false;
    else if (key.toLowerCase() === "c" && finished && !offline) comment();
    else return false;
    return true;
  };
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target as Element;
    const page = root.current?.closest("[role=tabpanel]");
    if (!page || page.closest("[inert]") || event.defaultPrevented || event.altKey) return;
    const cmd = event.metaKey || event.ctrlKey;
    const arrow = !cmd && !event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight");
    if (playing && !arrow && (cmd || event.key.toLowerCase() !== "c")) return;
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
      return turn(message.key === "ArrowLeft" ? -1 : 1);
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
    if (message.key === "Escape") setPinning(false);
    else go(index + (message.key === "ArrowLeft" ? -1 : 1));
  };

  return (
    <div ref={root} data-room="" tabIndex={-1} data-slot="design-side" data-feature={fid} data-title={board?.title ?? ""} data-frame={chosen?.id ?? ""} data-name={chosen?.name ?? ""} className="@container absolute inset-0 overflow-clip bg-mockup-stage outline-none">
      {board && some && (
        <div ref={pane} {...drag} className={cx("board-stage absolute inset-0 select-none", dragging ? "cursor-grabbing" : held && "cursor-grab")}>
          <div ref={world} data-play={playing || undefined} data-cols={cols} data-row={row} className={cx("board-world", (held || dragging) && "pointer-events-none")}>
            {designs.map((each, index) => {
              const { frame, is, later } = each;
              const design = designOf(frame), on = index === at, seen = canSee(frame), done = isDone(each) && seen, open = takesComments(board, each);
              const older = round !== last && is !== "building";
              return (
                <section key={`${round}:${frame.id}`} aria-label={frame.name || "A design to come"} aria-current={on || undefined} data-order={index} data-dim={older || is === "passed" || undefined} data-playing={index === play ? (board.screen ?? "desktop") : undefined} data-commenting={(index === play && commenting) || undefined} data-width={widthOf(board, frame)} className="design-place" onPointerDownCapture={() => point(index)}>
                  <Head name={frame.name} faint={is === "queued" && !each.from} says={is === "improving" && <span role="status" className="frame-status shimmer truncate" data-shimmer="">Improving</span>} on={on} onClick={() => point(index)}>
                    {done && <span className="frame-copy"><CopyDesign shot={design.shot} /></span>}
                    {done && <span className="frame-play"><PlayDesign onClick={() => (flyFrom(index), start(frame))} /></span>}
                    {done && <span className="frame-build"><BuildButton session={session} board={board} design={design} quiet={older} disabled={offline || isDraft(board, frame.id) || (isBusy(board) && is !== "building" && is !== "built")} /></span>}
                  </Head>
                  {seen ? (
                    <LiveDesign
                      ref={(el) => void (el ? frames.current.set(frame.id, el) : frames.current.delete(frame.id))}
                      session={session}
                      id={designKey(session, fid, frame.name, round)}
                      design={design}
                      screen={board.screen ?? "desktop"}
                      offline={offline || !frame.url || old(frame)}
                      // Commented on, it's as tall as it is and scrolls in the tab, its comments with it.
                      playing={index === play && !commenting}
                      commented={index === play && commenting}
                      onMessage={(message) => hear(index, message)}
                    >
                      {commenting && !open && <div title={NOT_YET} className="absolute inset-0 z-10 cursor-not-allowed" />}
                      {(!playing || (index === play && commenting)) && <Pins session={session} board={board} design={design} live={() => frames.current.get(frame.id) ?? null} commenting={commenting && open} active={on} onDone={() => setPinning(false)} />}
                      {!playing && <Marks design={each} again={next?.frame === frame.id ? next.again : undefined} onLater={() => openRound(session, board, later!, board.frames.find((one) => one.from === frame.id && one.round === later)?.name)} />}
                    </LiveDesign>
                  ) : (
                    <Coming design={each} phone={phone} first={index === 0} again={next?.frame === frame.id ? next.again : undefined} />
                  )}
                </section>
              );
            })}
            {built && picked && <Built key={built.id} at={designs.findIndex(({ frame }) => frame === picked)} session={session} board={board} frame={built} design={designOf(picked)} active={active} offline={offline} />}
          </div>
        </div>
      )}
      {!(board && some) && (
        <div className="absolute inset-0 flex items-center justify-center px-7 pb-32">
          {!board && status === `${session}\0loading` ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><SidebarSpinner className="size-4 motion-safe:animate-row-spin" />Loading mockups…</p>
          ) : !board && (status === `${session}\0error` || status === `${session}\0missing`) ? (
            <EmptyState variant="centered" icon={Grid} title="Couldn’t load mockups" detail="Try again once Brigadier reconnects." />
          ) : (
            <EmptyState variant="centered" icon={Grid} title="No mockups yet" detail="Ask in the chat to draw a screen, and it will appear here." />
          )}
        </div>
      )}
      {some && !playing && <ZoomPill onFit={fit} />}
      {rounds.length > 1 && !playing && <RoundPicker rounds={rounds} round={round} drawing={rounds.find((each) => isDrawn(board, each))} onChange={(to) => to !== round && ((seenAt.current = null), lookAt(to))} />}
      <MiniChat
        over={over}
        session={session}
        active={active}
        bodyRef={chat}
        keep={some && !playing ? ZOOM : 0}
        news={newer && "Changed as you asked"}
        onEscape={() => (commenting ? (setPinning(false), true) : playing && (stop(), true))}
        tools={playing ? (
          <PlayTools board={board!} frame={designs[play]!.frame} comment={{ on: commenting, finished, offline, onClick: comment }} onPlay={start} onTurn={others.length > 1 ? turn : undefined} onClose={stop} />
        ) : some && <CommentTool on={commenting} finished={finished} offline={offline} onClick={comment} />}
        end={playing && (newer ? (
          <Button size="sm" className="min-w-18 rounded-capsule" onMouseDown={keepFocus} onClick={() => start(newer, designs[play]!.later)}>See it</Button>
        ) : (
          <BuildButton session={session} board={board!} design={designOf(designs[play]!.frame)} disabled={offline || isDraft(board!, designs[play]!.frame.id) || (isBusy(board!) && designs[play]!.is !== "building" && designs[play]!.is !== "built")} />
        ))}
      />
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
const Head = ({ name, faint, says, on = false, onClick, children }: { name: string; faint?: boolean; says: ReactNode; on?: boolean; onClick?: () => void; children?: ReactNode }) => (
  <div className="frame-label">
    <div className="frame-row">
      {name ? <button type="button" title={name} aria-pressed={on} onClick={onClick} className={cx("frame-name cursor-pointer rounded-control font-medium transition-colors focus-visible:focus-ring", faint && "text-faint-foreground!")}>{name}</button> : <span aria-hidden className="h-2 w-24 rounded-capsule bg-fill" />}
      {says}
      <span className="min-w-0 flex-1" />
      {children}
    </div>
  </div>
);

function ZoomPill({ onFit }: { onFit: () => void }) {
  const percent = useSyncExternalStore(onCam, () => Math.round(cam.z * 100));
  return (
    <div onMouseDown={keepFocus} className="canvas-chrome end-3 bottom-3 canvas-zoom flex items-center gap-0.5 p-1 text-xs">
      <button type="button" className="tool-btn size-7 cursor-pointer focus-visible:focus-ring" aria-label="Zoom out" title={`Zoom out  ${pressOf("CmdOrCtrl+-")}`} onClick={() => zoomBy(1 / 1.25)}><Minus /></button>
      <button type="button" className="w-11 cursor-pointer rounded-control text-center text-muted-foreground tabular-nums hover:text-foreground focus-visible:focus-ring" title={`100%  ${pressOf("CmdOrCtrl+0")}`} onClick={zoomTo100}>{percent}%</button>
      <button type="button" className="tool-btn size-7 cursor-pointer focus-visible:focus-ring" aria-label="Zoom in" title={`Zoom in  ${pressOf("CmdOrCtrl+=")}`} onClick={() => zoomBy(1.25)}><Plus /></button>
      <span className="mx-0.5 h-4 w-px bg-divider" />
      <button type="button" className="tool-btn size-7 cursor-pointer focus-visible:focus-ring" aria-label="Fit" title={`Fit  ${pressOf("Shift+1")}`} onClick={onFit}><Expand /></button>
    </div>
  );
}

/** Over a design that can be seen: how its work stands, and the round that took it further. */
const Marks = ({ design, again, onLater }: { design: RoundDesign; again?: () => void; onLater: () => void }) => {
  const ended = design.is === "stopped" || design.is === "failed";
  return (
    <>
      {ended && <div className="frame-status absolute inset-0 z-20 m-auto flex size-max"><Over design={design} again={again} /></div>}
      {(design.is === "building" || design.later) && (
        <p className="absolute inset-x-0 z-20 mx-auto flex w-max flex-col items-center gap-2">
          {design.later && <button type="button" onClick={onLater} className="flex cursor-pointer items-center gap-1 rounded-capsule border border-border bg-card px-3 py-1 text-sm whitespace-nowrap shadow-mockup-control hover:border-resize-line focus-visible:focus-ring">Changed in round {design.later}<ArrowRight className="size-icon-sm text-muted-foreground" /></button>}
          {design.is === "building" && <Over design={design} />}
        </p>
      )}
    </>
  );
};

/** The place of a design with no look of its own yet: the one it is made from, lying back, and how its work stands. */
const Coming = ({ design, phone, first, again }: { design: RoundDesign; phone: boolean; first: boolean; again?: () => void }) => {
  const still = design.from && (design.from.shot || stillOf(design.from));
  return (
    <div className="design-box relative flex items-center justify-center" data-ratio={phone ? 393 / 852 : 1.6}>
      <div className="absolute inset-0 overflow-clip">
        {still ? <img src={still} alt="" draggable={false} className="size-full object-cover object-top opacity-disabled" /> : <div aria-hidden className="design-dots absolute inset-0" />}
      </div>
      <div className="frame-status relative flex justify-center">
        {design.is === "next" ? first && <span role="status" className="shimmer text-sm whitespace-nowrap" data-shimmer="">Finding ideas</span> : <Over design={design} again={again} />}
      </div>
    </div>
  );
};

/** The place of a build with nothing to show yet, or that never got there. */
const Empty = ({ board, frame, children }: { board: Board; frame?: BoardFrame; children: ReactNode }) => (
  <div className="design-box flex items-center justify-center rounded-surface border border-border bg-card px-4" data-ratio={frame?.w && frame.h ? frame.w / frame.h : board.screen === "phone" ? 0.65 : 1.6}>
    {children}
  </div>
);

/** The app as built from a design, beside it, the one `at` on the canvas: live at its own address, its picture till that's up and once its server stops. */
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
    <section aria-label={`${design.name}, built`} data-order={at} data-width={widthOf(board, frame)} className="design-place animate-fade-in" onPointerLeave={() => setInside(false)}>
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
