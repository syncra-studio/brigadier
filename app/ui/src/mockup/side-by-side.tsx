// The Mockups tab: an app area's newest designs side by side, live, its build beside the one it came from, with the
// chat's composer and the card's own row of controls under them.
import { type ReactNode, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { featureId, frameWork, frameWords } from "../../../shared/board";
import type { PageMessage } from "../../../shared/design";
import { type Board, type BoardDesign, type BoardFrame, shownOf } from "../../../shared/mockup";
import { Button } from "../components/button";
import { inField } from "../components/composer/decision-parts";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { DrawBoundary } from "../components/thread/error-state";
import { useDaemonStatus, useThreadStatus } from "../daemon";
import { ExternalLink, Grid, SidebarSpinner } from "../icons";
import { Chat } from "../icons/thread";
import { MiniChat } from "../session/minichat";
import { ChatHost } from "../shell/tab-views";
import { act, answers, seeInApp } from "./acts";
import { setView, useBoardOf, useViewOf } from "./board";
import { designKey, setKey, show, useShowing } from "./bridge";
import { AskLink, Pins, Stage } from "./card";
import { ControlRow } from "./controls";
import { LiveDesign } from "./frame";

type Props = { session: string; feature?: number; active: boolean };

export const MockupsTab = (props: Props) => (
  <DrawBoundary key={`${props.session}:${props.feature ?? ""}`} summary="This board couldn’t be shown" className="mx-auto min-h-0 w-full max-w-reading flex-1 px-6 pt-8">
    <SideBySide {...props} />
  </DrawBoundary>
);

const designOf = (frame: BoardFrame): BoardDesign => ({ name: frame.name, frame: frame.id, url: frame.url, shot: frame.shot ?? "", w: frame.w, h: frame.h, at: frame.at });

/** Drawn before a design had a page of its own: its address was a server's, long gone. */
const old = (design: { url: string }) => /^https?:/i.test(design.url);

function SideBySide({ session, feature, active }: Props) {
  const board = useBoardOf(session, (each) => each, feature);
  const offline = useDaemonStatus().daemon === null;
  const status = useThreadStatus();
  const host = useContext(ChatHost);
  const open = useViewOf(session, (view) => view.chat);
  const chat = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const [commenting, setCommenting] = useState(false);
  const [link, setLink] = useState<string | null>(null);

  const fid = board ? featureId(board) : (feature ?? 0);
  const set = setKey(session, fid, board?.version);
  const showing = useShowing(set);
  const drawn = board?.frames.filter((frame) => frame.kind === "direction") ?? [];
  const designs = drawn.map(designOf);
  const at = shownOf(designs, showing);
  const design = designs[at];
  const built = board?.picked ? board.frames.findLast((frame) => frame.kind === "built") : undefined;
  const drawer = board?.agents.find((agent) => agent.role === "designer" && (agent.state === "working" || agent.state === "waiting"));
  // Nothing to see yet: the place they come to, as in the chat.
  const stage = !!drawer && !designs.some((each) => each.url || each.shot);
  const some = !!design && !stage;
  const { stage: scroller, row, zoom, touched, hand, setHand, pan, all } = useZoom(active && some, `${set}:${drawn.length}:${built?.id}`);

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
  }, [reach, session, fid]);

  // The session's one chat moves in over its tab while that's in front.
  useLayoutEffect(() => (active && host && chat.current ? host(chat.current) : undefined), [active, host]);

  // One chosen with the pointer is under it already; from the keys, the menu or the chat's card it may be out of view.
  const pointed = useRef(false);
  const go = (next: number) => designs.length && show(set, designs[(next + designs.length) % designs.length]!.name);
  const point = (next: number) => {
    if (next === at) return;
    pointed.current = true;
    go(next);
  };
  useEffect(() => {
    if (active && !pointed.current) row.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    pointed.current = false;
  }, [at, active, row]);

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target as Element;
    const page = root.current?.closest("[role=tabpanel]");
    if (!page || page.closest("[inert]") || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if ((target !== document.body && !page.contains(target)) || inField(target) || target.closest("[role=menu], [role=dialog], [data-minichat]")) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    go(at + (event.key === "ArrowLeft" ? -1 : 1));
  });
  useEffect(() => {
    if (!active) return;
    const key = (event: KeyboardEvent) => onKey(event);
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [active]);

  const hear = (index: number, message: PageMessage) => {
    if (message.type === "hand") setHand(message.down);
    if (message.type === "fit") all();
    if (message.type === "pan") pan(message.dx * zoom, message.dy * zoom);
    if (message.type === "focus") {
      touched();
      point(index);
    }
    if (message.type === "link") setLink(message.url);
    if (message.type !== "key") return;
    // The next key is the tab's.
    root.current?.focus({ preventScroll: true });
    if (message.key === "Escape") setCommenting(false);
    else go(index + (message.key === "ArrowLeft" ? -1 : 1));
  };

  const toggle = { tooltip: open ? "Hide chat" : "Show chat", icon: <Chat />, onClick: () => setView(session, { chat: !open }) };
  return (
    <div ref={root} data-room="" tabIndex={-1} data-slot="design-side" data-feature={fid} data-title={board?.title ?? ""} data-frame={design?.frame ?? ""} data-name={design?.name ?? ""} className="absolute inset-0 overflow-clip bg-mockup-stage outline-none">
      {board && some ? (
        <div ref={scroller} data-zoom={zoom} data-hand={hand || undefined} className="design-side absolute inset-0 flex items-start overflow-auto">
          <div ref={row} className="flex w-max items-start gap-7 px-7 pt-10 pb-48">
            {designs.map((each, index) => {
              const frame = drawn[index]!;
              const on = index === at;
              const live = !!each.url && !old(each);
              const seen = live || !!each.shot;
              return [
                <section key={each.frame} aria-label={each.name} aria-current={on || undefined} data-width={widthOf(board, frame)} className="design-place" onPointerDownCapture={() => point(index)}>
                  <Head name={each.name} says={seen ? <Words board={board} frame={frame} /> : null} on={on} onClick={() => point(index)} />
                  {seen ? (
                    <LiveDesign
                      ref={(el) => void (el ? frames.current.set(each.frame, el) : frames.current.delete(each.frame))}
                      session={session}
                      id={designKey(session, fid, each.name)}
                      design={each}
                      screen={board.screen ?? "desktop"}
                      offline={offline || !live}
                      onMessage={(message) => hear(index, message)}
                    >
                      <Pins session={session} board={board} design={each} live={() => frames.current.get(each.frame) ?? null} commenting={commenting} active={on} onDone={() => setCommenting(false)} />
                    </LiveDesign>
                  ) : (
                    <Empty frame={frame} board={board} />
                  )}
                </section>,
                built && board.picked === each.frame && <Built key={built.id} session={session} board={board} frame={built} design={each} active={active} offline={offline} />,
              ];
            })}
          </div>
        </div>
      ) : (
        <div className="absolute inset-0 flex items-center justify-center px-7 pb-32">
          {stage ? (
            <div className="w-full max-w-reading"><Stage screen={board?.screen ?? "desktop"} names={designs.map((each) => each.name)} worker={drawer.id} board={board ?? undefined} held={drawer.state === "waiting" ? drawer.line : undefined} /></div>
          ) : !board && status === `${session}\0loading` ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><SidebarSpinner className="size-4 motion-safe:animate-row-spin" />Loading mockups…</p>
          ) : !board && (status === `${session}\0error` || status === `${session}\0missing`) ? (
            <EmptyState variant="centered" icon={Grid} title="Couldn’t load mockups" detail="Try again once Brigadier reconnects." />
          ) : (
            <EmptyState variant="centered" icon={Grid} title="No mockups yet" detail="Ask in the chat to draw a screen, and it will appear here." />
          )}
        </div>
      )}
      <MiniChat
        active={active}
        open={open}
        onOpenChange={(next) => setView(session, { chat: next })}
        bodyRef={chat}
        onEscapeBefore={() => commenting && (setCommenting(false), true)}
        onFoldReply={() => setView(session, { reading: null })}
        bar={some && <ControlRow session={session} board={board} designs={designs} at={at} onAt={go} commenting={commenting} onCommenting={setCommenting} offline={offline} side={toggle} />}
      />
      <AskLink session={session} link={link} onDone={() => setLink(null)} />
    </div>
  );
}

/** How wide a design is at real size; a build is as wide as what it was built from. */
const widthOf = (board: Board, frame: BoardFrame) => (board.screen === "phone" ? Math.min(frame.w || 393, 393) : frame.w || 1024);

/** What's being done to a design or a build, or how that ended; nothing once it's ready. */
const Words = ({ board, frame }: { board: Board; frame: BoardFrame }) => {
  const words = frameWords(board, frame);
  const works = frameWork(board, frame) === "working";
  return words && <span role="status" title={words} className={cx("min-w-0 truncate text-sm text-muted-foreground", works && "shimmer")} data-shimmer={works ? "" : undefined}>{words}</span>;
};

const Head = ({ name, says, on = false, onClick, children }: { name: string; says: ReactNode; on?: boolean; onClick?: () => void; children?: ReactNode }) => (
  <div className="flex h-8 items-baseline gap-2 text-sm">
    <button type="button" aria-pressed={on} onClick={onClick} className={cx("max-w-full min-w-0 shrink-0 cursor-pointer truncate rounded-control transition-colors focus-visible:focus-ring", on ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>{name}</button>
    {says}
    {children}
  </div>
);

/** The place of a design or a build with nothing to show yet, or that never got there. */
const Empty = ({ board, frame }: { board: Board; frame: BoardFrame }) => (
  <div className="design-box flex items-center justify-center rounded-panel border border-border bg-card px-4" data-ratio={frame.w && frame.h ? frame.w / frame.h : board.screen === "phone" ? 0.65 : 1.6}>
    <Words board={board} frame={frame} />
  </div>
);

/** The app as built from a design, beside it: live at its own address, its picture till that's up and once its server stops. */
function Built({ session, board, frame, design, active, offline }: { session: string; board: Board; frame: BoardFrame; design: BoardDesign; active: boolean; offline: boolean }) {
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
  const start = () => {
    setStarting(true);
    void act(session, { verb: "wake", frame: frame.id, start: true }).then((yes) => (setStarting(false), yes && setUp(true)));
  };
  const shot = frame.shot;
  const failed = frame.state === "failed";
  return (
    <section aria-label={`${design.name}, built`} data-width={widthOf(board, frame)} className="design-place animate-fade-in">
      <Head name={design.name} says={!live && !shot ? null : frame.state === "ready" && !frameWork(board, frame) ? <span className="min-w-0 truncate text-muted-foreground">{asleep ? "Not running" : "Built"}</span> : <Words board={board} frame={frame} />}>
        {asleep && <Button variant="link-blue" size="inline" className="ms-auto shrink-0" disabled={starting} onClick={start}>{starting ? "Starting…" : "Start it again"}</Button>}
        {frame.state === "ready" && !asleep && <Button variant="link-blue" size="inline" className="ms-auto shrink-0" onClick={() => void seeInApp(session, frame)}>See it in your app<ExternalLink className="size-icon-xs" /></Button>}
        {failed && <Button variant="link-blue" size="inline" className="ms-auto shrink-0" disabled={offline} onClick={() => void act(session, { verb: "build", frame: design.frame })}>Try again</Button>}
      </Head>
      {live || shot ? (
        <div className="design-box relative overflow-clip rounded-panel" data-height={frame.h || undefined} data-ratio={1.6}>
          {shot && !(live && loaded === frame.url) && <img src={shot} alt={`${design.name}, built`} className="absolute inset-0 size-full object-cover object-top" />}
          {live && <iframe key={frame.url} src={frame.url} title={`${design.name}, built`} sandbox="allow-scripts allow-forms allow-same-origin" onLoad={() => (setLoaded(frame.url), setLoads((n) => n + 1))} className={cx("design-page relative block", loaded !== frame.url && "opacity-0")} />}
        </div>
      ) : (
        <Empty board={board} frame={frame} />
      )}
    </section>
  );
}

const LEAST = 0.1, MOST = 2;
/** How big the designs are drawn: all of them in view till the user zooms, by a pinch or the keys; scrolling is the browser's own. */
function useZoom(active: boolean, what: string) {
  const stage = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(1);
  const [hand, setHand] = useState(false);
  const [own, setOwn] = useState<number | null>(null);
  const zoom = own ?? fit;
  const now = useRef(zoom);
  now.current = zoom;
  // What stays under the pointer as the size changes: a part of the design there.
  const held = useRef<{ el: Element; x: number; y: number; left: number; top: number } | null>(null);
  // Used since the last fit: one that grows from a click in it stays the size it is.
  const used = useRef("");
  const size = () => `${stage.current?.clientWidth}:${stage.current?.clientHeight}`;

  const touched = () => (used.current = size());
  const pan = (dx: number, dy: number) => {
    touched();
    stage.current?.scrollBy({ left: -dx, top: -dy, behavior: "instant" });
  };
  const refit = useEffectEvent((reset = false) => {
    const el = stage.current, line = row.current;
    if (!active || document.hidden || !el?.clientWidth || !el.clientHeight || !line || (!reset && (own !== null || used.current === size()))) return;
    const boxes = [...line.querySelectorAll(".design-box")].map((box) => box.getBoundingClientRect());
    const wide = boxes.reduce((sum, box) => sum + box.width, 0), tall = Math.max(...boxes.map((box) => box.height));
    if (!wide || tall <= 0) return;
    const { width, height } = line.getBoundingClientRect();
    const next = Math.min(1, ((el.clientWidth - width + wide) * zoom) / wide, ((el.clientHeight - height + tall) * zoom) / tall);
    setFit((was) => Math.abs(next - was) < 0.0001 ? was : Math.max(LEAST, next));
    el.scrollTo({ left: line.offsetLeft + (width - el.clientWidth) / 2, top: line.offsetTop + (height - el.clientHeight) / 2, behavior: "instant" });
  });
  const to = useEffectEvent((next: number, x?: number, y?: number) => {
    next = Math.min(MOST, Math.max(LEAST, next));
    if (next === zoom) return;
    const { left, top, width, height } = stage.current!.getBoundingClientRect();
    const px = x ?? left + width / 2, py = y ?? top + height / 2;
    const far = (el: Element) => { const box = el.getBoundingClientRect(); return Math.max(box.left - px, px - box.right, 0); };
    // From all of them in view, the keys go to the selected one.
    const chosen = own === null && x === undefined ? row.current!.querySelector("[aria-current] .design-box") : null;
    const el = chosen ?? [...row.current!.querySelectorAll(".design-box")].sort((a, b) => far(a) - far(b))[0];
    if (el) {
      const box = el.getBoundingClientRect();
      held.current = { el, x: px, y: py, left: chosen ? 0.5 : (px - box.left) / box.width, top: (py - box.top) / box.height };
    }
    now.current = next;
    setOwn(next);
  });
  const all = useEffectEvent(() => {
    used.current = "";
    held.current = null;
    setOwn(null);
    refit(true);
  });
  const key = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || stage.current?.closest("[inert]")) return;
    const cmd = event.metaKey || event.ctrlKey;
    if (!cmd && event.code === "Space" && !inField(event.target) && !(event.target instanceof Element && event.target.closest("button"))) setHand(true);
    else if (cmd && event.code === "Digit0") to(1);
    else if (cmd && (event.key === "=" || event.key === "+")) to(now.current * 1.25);
    else if (cmd && event.key === "-") to(now.current / 1.25);
    else if (!cmd && event.shiftKey && event.code === "Digit1" && !inField(event.target as Element)) {
      all();
    } else return;
    event.preventDefault();
  });

  useLayoutEffect(() => {
    const was = held.current;
    held.current = null;
    if (!was || !stage.current) return;
    const box = was.el.getBoundingClientRect();
    stage.current.scrollBy({ left: box.left + was.left * box.width - was.x, top: box.top + was.top * box.height - was.y, behavior: "instant" });
  }, [zoom]);
  // Another set, or a build beside it: all of it comes in view.
  useLayoutEffect(() => all(), [what]);
  useEffect(() => {
    const el = stage.current;
    if (!active || !el) return;
    const measure = () => refit();
    const sizes = new ResizeObserver(measure);
    sizes.observe(el);
    sizes.observe(row.current!);
    const wheel = (event: WheelEvent) => {
      // A pinch, as the browser tells it.
      if (!event.ctrlKey && !event.metaKey) return void touched();
      event.preventDefault();
      to(now.current * Math.exp(-event.deltaY / 100), event.clientX, event.clientY);
    };
    const press = (event: KeyboardEvent) => key(event);
    const release = (event: KeyboardEvent) => event.code === "Space" && setHand(false);
    const blur = () => setHand(false);
    const down = (event: PointerEvent) => {
      if (event.button !== 1 && (event.button !== 0 || (event.target as Element).closest(".design-box, button, input"))) return;
      event.preventDefault();
      el.setPointerCapture(event.pointerId);
      el.focus({ preventScroll: true });
    };
    const move = (event: PointerEvent) => {
      if (el.hasPointerCapture(event.pointerId)) pan(event.movementX, event.movementY);
    };
    // Keep part of a design in view, even at a corner where the last one is shorter.
    const limit = () => {
      if (!row.current || !el.clientWidth) return;
      const pane = el.getBoundingClientRect();
      const boxes = [...row.current.querySelectorAll(".design-box")].map((box) => box.getBoundingClientRect());
      const dx = Math.min(0, boxes.at(-1)!.right - pane.left - 24) || Math.max(0, boxes[0]!.left - pane.right + 24);
      const visible = boxes.filter((box) => box.right - dx > pane.left && box.left - dx < pane.right);
      const dy = Math.min(0, Math.max(...visible.map((box) => box.bottom)) - pane.top - 24) || Math.max(0, boxes[0]!.top - pane.bottom + 24);
      if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) el.scrollBy({ left: dx, top: dy, behavior: "instant" });
    };
    el.addEventListener("scroll", limit);
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    document.addEventListener("visibilitychange", measure);
    addEventListener("keyup", release);
    addEventListener("blur", blur);
    el.addEventListener("wheel", wheel, { passive: false });
    addEventListener("keydown", press);
    return () => {
      sizes.disconnect();
      el.removeEventListener("scroll", limit);
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      document.removeEventListener("visibilitychange", measure);
      removeEventListener("keyup", release);
      removeEventListener("blur", blur);
      el.removeEventListener("wheel", wheel);
      removeEventListener("keydown", press);
    };
  }, [active]);
  return { stage, row, zoom, touched, hand, setHand, pan, all };
}
