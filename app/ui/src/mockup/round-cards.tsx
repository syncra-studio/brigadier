// A round's designs in the chat, where it was asked for: each a card of its own, as still pictures. They're live in the Mockups tab only.
import { type ReactNode, useEffect, useRef, useSyncExternalStore } from "react";

import { featureId } from "../../../shared/board";
import { type Board, directionsOf, lastRound } from "../../../shared/mockup";
import { doing, drawerOf, hasLook, newsOf, type RoundDesign, roundDesigns, roundHead, stillOf } from "../../../shared/rounds";
import { cx } from "../components/cx";
import { Check, Clock, ExclamationMarkCircle, SidebarSpinner } from "../icons";
import { CHAT, openTab, useTabs } from "../shell/tab-store";
import { act, seeBoard } from "./acts";
import { look, setKey, show } from "./bridge";
import { Since, useDrawer } from "./card";

/** A round's designs as they stand now, and what their worker says where it stands still. */
export function useRoundDesigns(board: Board | null | undefined, round: number): RoundDesign[] {
  const drawer = drawerOf(board);
  const { step, still } = useDrawer({ worker: drawer?.id, held: drawer?.state === "waiting" ? drawer.line : undefined });
  return board ? roundDesigns(board, round, step, still) : [];
}

/** Opens a round in the Mockups tab, at one of its designs. The newest is followed: the round after it takes its place. */
export function openRound(session: string, board: Board, round: number, name?: string): void {
  const feature = featureId(board);
  look(session, feature, { round, newest: lastRound(board) });
  if (name) show(setKey(session, feature, round), name);
  openTab(session, "mockups", String(feature));
}

/** Whether something is drawn or built on a board now: one at a time. */
export const isBusy = (board: Board) => board.agents.some(({ state }) => state === "working" || state === "waiting");
/** Goes on with a round that stopped or failed, from its first design not done: only the newest, while nothing else works. */
export function goOn(session: string, board: Board, round: number, designs: readonly RoundDesign[]): { frame: string; again: () => void } | undefined {
  const next = designs.find(({ is }) => is === "stopped" || is === "failed");
  if (!next || round !== lastRound(board) || isBusy(board)) return;
  const frame = next.frame.id;
  return { frame, again: () => void act(session, { verb: "continue", frame }) };
}

/** Over a design: what's done to it now and for how long, that it waits its turn, or how that ended. */
export function Over({ design, again, small }: { design: RoundDesign; again?: () => void; small?: boolean }) {
  const { is, at, held } = design;
  const works = is !== "next" && is !== "improving" && doing(design);
  const ended = is === "stopped" || is === "failed";
  if (!works && !ended && is !== "queued") return null;
  const icon = small ? "size-icon-xs" : "size-icon-sm";
  return (
    <span className={cx("relative z-20 flex max-w-full min-w-0 items-center gap-1.5 rounded-capsule border border-border bg-card whitespace-nowrap shadow-mockup-control", small ? "h-6 px-2.5 text-xs" : "h-9 px-3.5 text-sm", ended && again && (small ? "pe-0.5" : "pe-1"))}>
      {works && !held && <SidebarSpinner className={cx("shrink-0 motion-safe:animate-row-spin", icon)} />}
      {(is === "queued" || (works && held)) && <Clock className={cx("shrink-0 text-muted-foreground", icon)} />}
      {is === "failed" && <ExclamationMarkCircle className={cx("shrink-0 text-destructive", small ? "size-icon-sm" : "size-icon-md")} />}
      {works && !held ? <span role="status" className="shimmer truncate" data-shimmer="">{works}</span> : <span role="status" title={held} className={cx("truncate", is === "failed" ? "text-destructive" : "text-muted-foreground")}>{works ? held : is === "queued" ? "Queued" : is === "failed" ? "Failed" : "Stopped"}</span>}
      {works && !!at && <Since at={at} />}
      {ended && again && <button type="button" onClick={again} className={cx("pointer-events-auto flex shrink-0 cursor-pointer items-center rounded-capsule bg-foreground font-medium text-background hover:opacity-90 focus-visible:focus-ring", small ? "ms-0.5 h-5 px-2" : "h-7 px-3")}>{is === "failed" ? "Try again" : "Continue"}</button>}
    </span>
  );
}

/** What goes on before a round's designs have names. */
export const Ideas = ({ design }: { design: RoundDesign }) => <span role="status" className={cx("text-sm whitespace-nowrap", design.held ? "text-muted-foreground" : "shimmer")} data-shimmer={design.held ? undefined : ""}>{design.held ?? doing(design)}</span>;

const Mark = ({ children }: { children: ReactNode }) => <span className="ms-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground">{children}</span>;

function Card({ design, label, older, phone, again, onOpen }: { design: RoundDesign; /** Its round, as read out. */ label: string; older: boolean; phone: boolean; again?: () => void; onOpen: () => void }) {
  const { frame, is, from } = design;
  const { name } = frame;
  const seen = hasLook(frame);
  const still = seen ? stillOf(frame) : from && stillOf(from);
  const faded = is === "passed" || (older && is !== "building");
  return (
    <li data-is={is} className="group/card relative min-w-0">
      <div className="relative overflow-clip rounded-thread border border-code-card-edge bg-code-card p-2 transition-colors group-hover/card:border-resize-line">
        <span aria-hidden className="design-dots pointer-events-none absolute inset-0" />
        <div data-ratio={phone ? 0.65 : 1.6} className="design-box relative flex items-center justify-center">
          {still && (
            <span data-phone={phone || undefined} className="design-still absolute inset-y-0 overflow-clip rounded-surface bg-code-card ring-1 ring-popover-edge">
              <img key={still} src={still} alt="" draggable={false} decoding="async" className={cx("absolute inset-0 size-full object-cover object-top transition-opacity duration-300", !seen ? "opacity-disabled" : faded && "opacity-disabled group-focus-within/card:opacity-100 group-hover/card:opacity-100")} />
            </span>
          )}
          <span className={cx("pointer-events-none relative z-20 flex max-w-full min-w-0 px-2", is === "building" && "mb-2 self-end")}><Over small design={design} again={again} /></span>
        </div>
      </div>
      <button type="button" aria-label={`Open ${name || "this design"} in Mockups, ${label}`} onClick={onOpen} className="absolute inset-0 z-10 cursor-pointer rounded-thread focus-visible:focus-ring" />
      <div className="mt-1.5 flex h-5 min-w-0 items-center gap-2 px-1 text-sm">
        {name ? <span title={name} className={cx("truncate font-medium transition-colors", faded ? "text-muted-foreground group-hover/card:text-foreground" : !still && is !== "drawing" && "text-faint-foreground")}>{name}</span> : <span aria-hidden className="h-2 w-20 rounded-capsule bg-fill" />}
        {is === "improving" && <Mark><SidebarSpinner className="size-icon-xs motion-safe:animate-row-spin" /><span role="status">{doing(design)}</span></Mark>}
        {is === "built" && <Mark><Check className="size-icon-xs" />Built</Mark>}
      </div>
    </li>
  );
}

/** The rounds whose cards are on the page, and whether they're in view there. */
const sights = new Map<string, boolean>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
const sightOf = (session: string, board: Board, round: number) => `${session}:${featureId(board)}:${round}`;
function setSight(key: string, on?: boolean): void {
  if (sights.get(key) === on) return;
  if (on === undefined) sights.delete(key);
  else sights.set(key, on);
  listeners.forEach((listener) => listener());
}
/** Whether a round's cards are in view; undefined where they aren't on the page. */
export const useSight = (session: string, board: Board | undefined, round: number) => useSyncExternalStore(subscribe, () => board && sights.get(sightOf(session, board, round)));

/** The rounds' cards on the page. */
const boxes = new Map<string, HTMLElement>();
const subscribeScroll = (listener: () => void) => {
  const off = subscribe(listener);
  addEventListener("scroll", listener, { capture: true, passive: true });
  return () => (off(), removeEventListener("scroll", listener, true));
};
/** Of the rounds in view in a chat, the one nearest its middle, as `<feature>:<round>`. */
export const useNearest = (session: string) => useSyncExternalStore(subscribeScroll, () => {
  let nearest: string | undefined, least = Infinity;
  for (const [key, box] of boxes) {
    const room = sights.get(key) && key.startsWith(`${session}:`) && box.closest("[data-room]")?.getBoundingClientRect();
    if (!room) continue;
    const { top, bottom } = box.getBoundingClientRect();
    const off = Math.abs(top + bottom - room.top - room.bottom);
    if (off < least) (least = off), (nearest = key.slice(session.length + 1));
  }
  return nearest;
});

/** How far in from the chat's edges cards count as in view, and how long most of them are to be there to be looked at. */
const EDGE = "-60px 0px", LOOK_MS = 1500;

/** A round, where it was asked for. The newest is in full; the ones before it lie back. */
export function RoundCards({ session, board, round }: { session: string; board: Board; round: number }) {
  const designs = useRoundDesigns(board, round);
  const front = useTabs(session).active === CHAT;
  const box = useRef<HTMLElement>(null);
  const older = round !== lastRound(board);
  const news = newsOf(board);
  const drawn = board.rounds?.find((each) => each.round === round)?.state === "drawing";
  const waits = front && !older && !!board.unseen && !drawn;
  const key = sightOf(session, board, round), feature = featureId(board);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined, most = false;
    const wait = () => {
      clearTimeout(timer);
      if (waits && most && document.hasFocus()) timer = setTimeout(() => seeBoard(session, feature), LOOK_MS);
    };
    const sight = new IntersectionObserver((entries) => {
      const { isIntersecting, intersectionRatio, intersectionRect, rootBounds } = entries.at(-1)!;
      setSight(key, isIntersecting);
      const now = intersectionRatio >= 0.6 || (!!rootBounds && intersectionRect.height >= rootBounds.height * 0.6);
      if (now !== most) (most = now), wait();
    }, { root: el.closest("[data-room]"), rootMargin: EDGE, threshold: [0, 0.2, 0.4, 0.6] });
    sight.observe(el);
    boxes.set(key, el);
    addEventListener("focus", wait);
    addEventListener("blur", wait);
    return () => (clearTimeout(timer), sight.disconnect(), removeEventListener("focus", wait), removeEventListener("blur", wait));
  }, [waits, key, session, feature]);
  useEffect(() => () => (boxes.delete(key), setSight(key)), [key]);
  if (designs.length === 0) return null;
  const named = designs.some(({ frame }) => frame.name);
  const { title, rest, ended, label } = roundHead(board, round);
  const next = goOn(session, board, round, designs);
  // What the agent is told the user sees: with several, none is the one looked at.
  const [only] = designs.length === 1 ? designs : [];
  return (
    <section ref={box} data-slot="design-card" data-feature={feature} data-title={board.title} data-frame={only?.frame.id} data-name={only?.frame.name} aria-label={`${label}${older ? "" : ", the newest"}`} className="design-round">
      <div className={cx("flex h-5 items-center gap-2 px-1 text-sm", !ended && "mb-2")}>
        <span className={cx("flex min-w-0 gap-1", older && "text-faint-foreground")}>
          <span title={title} className={cx("truncate", !older && "font-medium")}>{title}</span>
          {rest && <span className={cx("shrink-0", !older && "text-muted-foreground")}>· {rest}</span>}
        </span>
        {news?.round === round && news.now === "ready" && <span role="img" aria-label="New" className="size-1.5 shrink-0 rounded-capsule bg-link" />}
        {drawn && (!named ? <Ideas design={designs[0]!} /> : designs.length > 1 && <span className="shrink-0 text-muted-foreground tabular-nums">{directionsOf(board, round).filter(hasLook).length} of {designs.length}</span>)}
      </div>
      {!ended && <ul aria-label="Designs" data-count={designs.length}>
        {designs.map((design) => <Card key={design.frame.id} design={design} label={label} older={older} phone={board.screen === "phone"} again={next?.frame === design.frame.id ? next.again : undefined} onOpen={() => openRound(session, board, round, design.frame.name)} />)}
      </ul>}
    </section>
  );
}
