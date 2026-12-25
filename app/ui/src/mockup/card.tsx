// Designs in the thread: one alone, live on a dotted stage with one row of controls, two or more as a row of small cards, and the stage while they're drawn.
import { type ReactNode, useEffect, useRef, useState } from "react";

import { listNames } from "../../../shared/accounts";
import { goneWords } from "../../../shared/board";
import { COMMENT_WORDS, type DesignComment, type DesignPin, designPins } from "../../../shared/chips";
import { type Board, type BoardDesign, type BoardScreen, CHANGED, changingStep, doingTo, type drawingOf, drawnAt, roundOfDesign } from "../../../shared/mockup";
import type { PageMessage } from "../../../shared/design";
import { asWorker } from "../../../shared/workers";
import { duration } from "../../../shared/words";
import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { useRow } from "../daemon";
import { Plus, SidebarSpinner } from "../icons";
import { Grid } from "../icons/tab";
import { addChip, dropChips, useChips } from "../panel/chips";
import { openTab } from "../shell/tab-store";
import { useSecond } from "../thread/words";
import { designKey, touch, under } from "./bridge";
import { BuildButton, ControlRow, isNewest, PlayDesign } from "./controls";
import { LiveDesign } from "./frame";

/** A spot on a design, as parts of its width and height. */
type Spot = { x: number; y: number };
const PIN = "design-pin absolute flex size-6 -translate-y-full items-center justify-center rounded-mockup-pin text-xs font-semibold text-foreground shadow-mockup-pin";
const SENT = "bg-mockup-pin", WAITING = "border-2 border-mockup-pin bg-card";
/** What opens beside a pin is this wide, its gap included. */
const BESIDE = 296;

/** A comment's place on a design's page as it's laid out now, and what the live page says lies there. */
async function placeOf(design: BoardDesign, live: HTMLIFrameElement | null, spot: Spot, box: DOMRect): Promise<Omit<DesignComment, "text">> {
  const w = Math.round(live?.offsetWidth || design.w || box.width), h = Math.round(live?.offsetHeight || design.h || box.height);
  const x = Math.round(spot.x * w), y = Math.round(spot.y * h);
  return { frame: design.frame, name: design.name, x, y, w, h, under: (live && (await under(live, x, y))) || null };
}

type PinsProps = { session: string; board: Board; design: BoardDesign; live: () => HTMLIFrameElement | null; commenting: boolean; /** The one selected of several: only its box for a new one stays open. */ active?: boolean; onDone: () => void };

type Draft = Spot & { place: ReturnType<typeof placeOf> };
/** A comment being typed: it outlives the page it's on, which a newer look replaces while the design is drawn. */
const typed = new Map<string, { draft: Draft; words: string }>();

/** A design's comments: numbered pins at their spots, each opening its words, and the box for a new one, which waits in the composer. */
export function Pins({ session, board, design, live, commenting, active = true, onDone }: PinsProps) {
  const { pins, next } = designPins(board, design, useChips(session));
  const key = designKey(session, board.id ?? 0, design.name, roundOfDesign(board, design));
  const [draft, setDraft] = useState(() => typed.get(key)?.draft ?? null);
  const [words, setWords] = useState(() => typed.get(key)?.words ?? "");
  const [open, setOpen] = useState<string | number | null>(null);
  const [inside, setInside] = useState(false);
  const layer = useRef<HTMLDivElement>(null);
  // What had the keyboard goes: Escape and the arrows stay with the designs.
  const clear = () => (setDraft(null), setWords(""), setOpen(null), layer.current?.focus({ preventScroll: true }));
  useEffect(() => void ((commenting && active) || (setDraft(null), setWords(""))), [commenting, active]);
  useEffect(() => void (commenting && active && (draft ? typed.set(key, { draft, words }) : typed.delete(key))), [commenting, active, draft, words, key]);
  const fit = (el: Element, x: number) => setInside(x + BESIDE > (el.closest("[data-room]") ?? document.documentElement).getBoundingClientRect().right);
  const add = () => {
    const text = words.trim();
    if (!draft || !text) return;
    void draft.place.then((place) => addChip(session, { kind: "design", id: crypto.randomUUID(), comment: { ...place, text } }));
    clear();
  };
  const idOf = (pin: DesignPin) => pin.chip ?? pin.n;
  const opened = pins.find((each) => idOf(each) === open);
  return (
    <div
      ref={layer}
      tabIndex={-1}
      className={cx("absolute inset-0 z-10 outline-none", commenting ? "cursor-crosshair" : "pointer-events-none")}
      onClick={(event) => {
        if (!commenting || event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        const spot = { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
        setOpen(null);
        // Words typed at another spot are a comment of their own.
        add();
        fit(event.currentTarget, event.clientX);
        setDraft({ ...spot, place: placeOf(design, live(), spot, box) });
      }}
    >
      {pins.map((each) => (
        <button key={idOf(each)} type="button" data-x={each.x} data-y={each.y} aria-expanded={open === idOf(each)} aria-label={`Comment ${each.n}${each.chip ? ", not sent yet" : ""}: ${each.text}`} onClick={(event) => (fit(event.currentTarget, event.currentTarget.getBoundingClientRect().left), setOpen(open === idOf(each) ? null : idOf(each)))} className={cx(PIN, each.chip ? WAITING : SENT, "pointer-events-auto cursor-pointer focus-visible:focus-ring")}>
          {each.n}
        </button>
      ))}
      {opened && (
        <div data-x={opened.x} data-y={opened.y} data-inside={inside || undefined} className="design-beside pointer-events-auto absolute z-30 w-60 rounded-panel border border-popover-edge bg-popover px-3.5 py-2.5 text-label shadow-raised animate-fade-in">
          <p className="wrap-break-word">{opened.text}</p>
          {opened.chip && <Button variant="link-blue" size="inline" className="mt-1.5" aria-label={COMMENT_WORDS.remove} onClick={() => (dropChips(session, [opened.chip!]), clear())}>Remove</Button>}
        </div>
      )}
      {draft && <span aria-hidden data-x={draft.x} data-y={draft.y} className={cx(PIN, WAITING, "pointer-events-none")}>{next}</span>}
      {draft && (
        <form
          key={`${draft.x} ${draft.y}`}
          onSubmit={(event) => (event.preventDefault(), add())}
          onKeyDown={(event) => (event.stopPropagation(), event.key === "Escape" && (clear(), onDone()))}
          data-x={draft.x}
          data-y={draft.y}
          data-inside={inside || undefined}
          className="design-beside absolute z-30 flex h-11 w-64 cursor-default items-center rounded-capsule border border-popover-edge bg-popover ps-4 pe-2 shadow-raised animate-fade-in"
        >
          <input autoFocus aria-label="Your comment" placeholder="What should change here?" value={words} onChange={(event) => setWords(event.target.value)} className="min-w-0 flex-1 bg-transparent text-label outline-none placeholder:text-faint-foreground" />
          <Button type="submit" size={null} variant={null} disabled={!words.trim()} aria-label="Add comment" title="Add comment" className={cx("flex size-7 rounded-capsule transition-colors", words.trim() ? "bg-foreground text-background" : "bg-fill-hover text-foreground")}><Plus className="size-icon-sm" /></Button>
        </form>
      )}
    </div>
  );
}

/** A design's link opens only once the user says so. */
export const AskLink = ({ session, link, onDone }: { session: string; link: string | null; onDone: () => void }) => (
  <ConfirmDialog
    open={link !== null}
    onOpenChange={(open) => open || onDone()}
    title={link && "Open this link?"}
    description={<span className="break-all">{link}</span>}
    confirm="Open"
    onConfirm={() => (openTab(session, "browser", link!), onDone())}
  />
);

/** The frame of the thread's own cards (thread/reply-cards.tsx). */
const FRAME = "relative rounded-thread border border-code-card-edge bg-code-card";
/** `words`: they fade out behind the words in the middle. */
const Dots = ({ words }: { words?: boolean }) => <div aria-hidden data-words={words || undefined} className="design-dots pointer-events-none absolute inset-0" />;

type DesignCardProps = { row: string; session: string; board: Board; title: string; screen: BoardScreen; design: BoardDesign; offline?: boolean; /** Opens it side by side. */ onSide?: (design: BoardDesign) => void; /** Opens it over the whole Mockups tab. */ onPlay?: (design: BoardDesign) => void; /** While it is drawn. */ doing?: StageProps };

/** One design alone: live, to use and comment on in its place. */
export function DesignCard({ row, session, board, title, screen, design, offline = false, onSide, onPlay, doing }: DesignCardProps) {
  const feature = board.id ?? 0;
  const [commenting, setCommenting] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLIFrameElement>(null);
  const newest = isNewest(board, design);

  const hear = (message: PageMessage) => {
    if (message.type === "focus") touch(row);
    if (message.type === "key" && message.key === "Escape") setCommenting(false);
    if (message.type === "link") setLink(message.url);
  };

  return (
    <div
      ref={card}
      role="group"
      aria-label={`Design: ${design.name}`}
      tabIndex={0}
      data-slot="design-card"
      data-feature={feature}
      data-title={title}
      data-frame={design.frame}
      data-name={design.name}
      onPointerDownCapture={() => touch(row)}
      onPointerDown={(event) => (event.target as HTMLElement).closest("input, button") || card.current?.focus({ preventScroll: true })}
      onKeyDown={(event) => event.key === "Escape" && setCommenting(false)}
      className={cx(FRAME, "outline-none focus-visible:focus-ring")}
    >
      <div className="relative p-3.5">
        <Dots />
        <div className="design-stack relative">
          <div className="flex w-full justify-center">
            <LiveDesign ref={live} session={session} id={designKey(session, feature, design.name, roundOfDesign(board, design))} design={design} screen={screen} offline={offline} onMessage={hear}>
              <Pins session={session} board={board} design={design} live={() => live.current} commenting={commenting && newest} onDone={() => setCommenting(false)} />
            </LiveDesign>
          </div>
        </div>
      </div>
      <ControlRow
        session={session}
        board={board}
        design={design}
        commenting={commenting && newest}
        onCommenting={setCommenting}
        offline={offline}
        side={onSide && { tooltip: "Open side by side", icon: <Grid />, onClick: () => onSide(design) }}
        onPlay={onPlay && (() => onPlay(design))}
      >
        {doing && <StageLine {...doing} className="*:truncate" />}
      </ControlRow>
      <AskLink session={session} link={link} onDone={() => setLink(null)} />
    </div>
  );
}

type StageProps = { names: string[]; /** Who draws them, and the board they are drawn on. */ worker?: string | null; board?: Board; /** Why the drawing waits. */ held?: string };

/** The set's worker, what it does now, and what it says where it stands still: paused, or held at a limit. */
export function useDrawer({ worker: id, held }: Pick<StageProps, "worker" | "held">) {
  const row = useRow(id ?? undefined);
  const worker = row?.worker && asWorker({ ...row, worker: row.worker });
  return { now: worker?.now, step: row?.worker?.drawing, still: held ?? (worker && worker.kind !== "working" ? worker.word : undefined) };
}

/** For how long the set has been drawn. */
function Since({ at }: { at: number }) {
  const now = useSecond(true);
  return <span className="shrink-0 text-faint-foreground tabular-nums">{duration(now - at)}</span>;
}

/** What is done now, or why it stands still, and since when. */
const Step = ({ says, still, since, className }: { says: string; still?: string; since?: number; className?: string }) => (
  <div className={cx("flex min-w-0 items-center justify-center gap-1.5 px-2.5 text-center text-sm", className)}>
    <p role="status" className="min-w-0 truncate">{still ? <span className="text-muted-foreground">{still}</span> : <span className="shimmer">{says}</span>}</p>
    {since !== undefined && <Since at={since} />}
  </div>
);

/** What the set's worker does now, as its row says it, and for how long the set has been drawn. */
function StageLine({ names, worker, board, held, className }: StageProps & { className?: string }) {
  const { now, still } = useDrawer({ worker, held });
  return <Step says={now ?? `Drawing ${listNames(names) || "the designs"}`} still={still} since={board?.stage?.at} className={className} />;
}

/** Over a design while it is changed: what is done to it. As the new one takes over it says that still, fading. */
function Changing({ on, children }: { on: boolean; children: ReactNode }) {
  const [last, setLast] = useState(on ? children : null);
  if (on && children !== last) setLast(children);
  return last && <div data-on={on || undefined} onTransitionEnd={(event) => event.target === event.currentTarget && !on && setLast(null)} className="design-changing pointer-events-none absolute inset-0 z-10 flex items-center justify-center px-5"><div className="min-w-0 rounded-capsule border border-border bg-card py-1 shadow-mockup-control">{last}</div></div>;
}

const OpenSide = ({ name, onSide }: { name: string; onSide: () => void }) => <button type="button" aria-label={`Open ${name} side by side`} onClick={onSide} className="absolute -inset-px z-10 cursor-pointer rounded-thread border border-transparent transition-colors hover:border-resize-line focus-visible:focus-ring" />;

type DesignRowProps = { session: string; feature: number; board?: Board; title: string; screen: BoardScreen; /** Each design, or only the name of one still to come. */ designs: ReturnType<typeof drawingOf>; offline?: boolean; onSide: (design: BoardDesign) => void; onPlay: (design: BoardDesign) => void; /** While the set is drawn. */ doing?: StageProps };

/** Two designs or more: small cards side by side, each opening side by side on its own. They're used and commented on there. */
export function DesignRow({ session, feature, board, title, screen, designs, offline = false, onSide, onPlay, doing }: DesignRowProps) {
  const { step, still } = useDrawer(doing ?? {});
  const at = drawnAt(designs, step);
  return (
    // No one design is the one looked at, so it names none.
    <div data-slot="design-card" data-feature={feature} data-title={title} className="design-row">
      <ul aria-label={`Designs: ${title}`} data-count={designs.length}>
        {designs.map((each, index) => {
          const design = each.frame ? each : undefined;
          const gone = design && goneWords(board ?? null, design);
          const coming = !!design?.coming;
          const says = doing && doingTo(each, index === at, step);
          const since = index === at ? board?.stage?.at : undefined;
          const off = offline || !!gone || !(design?.url || design?.shot);
          return (
            <li key={each.name}>
              <div className={FRAME}>
                <Dots />
                <div className="p-3.5">
                  <div className="design-stage relative mx-auto" data-width={screen === "phone" ? 393 : undefined}>
                    {/* Its page is only looked at here: the card's button is over it, and the keyboard passes it by. */}
                    {design && <LiveDesign ref={(el) => void (el && (el.inert = true))} session={session} id={designKey(session, feature, design.name, roundOfDesign(board, design))} design={design} screen={screen} offline={offline} />}
                  </div>
                </div>
                <Changing on={coming}>{index === at && <Step says={changingStep(each.name, step)} still={still} since={since} />}</Changing>
                {design && gone !== "Taken out" && <OpenSide name={design.name} onSide={() => onSide(design)} />}
              </div>
              <div className="mt-2 flex h-7 items-center gap-2 px-1 text-sm">
                <span className="flex min-w-0 flex-1 gap-2">
                  <span title={each.name} className="truncate font-medium">{each.name}</span>
                  {design?.changed && !gone && <span className="shrink-0 text-muted-foreground">{CHANGED}</span>}
                </span>
                {design && (design.url || design.shot) && gone !== "Taken out" && <PlayDesign onClick={() => onPlay(design)} />}
                {!doing ? (
                  gone ? <span className="shrink-0 text-muted-foreground">{gone}</span> : <BuildButton session={session} board={board ?? null} design={design!} disabled={off} />
                ) : (
                  says && !(coming && index === at) && <Doing says={still ?? says} still={!!still} since={since} />
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Under a card while the set is drawn: what is done to it. */
const Doing = ({ says, still, since }: { says: string; still: boolean; since?: number }) => (
  <span className="flex max-w-2/3 shrink-0 items-center gap-1.5 text-sm text-muted-foreground">
    {!still && <span className="inline-flex shrink-0 motion-safe:animate-row-spin"><SidebarSpinner className="size-icon-xs" /></span>}
    <span role="status" title={says} className="truncate">{says}</span>
    {since !== undefined && <Since at={since} />}
  </span>
);

/** The place the designs come to, till the first of them works: as tall as their card. */
export function Stage({ screen, ...doing }: StageProps & { screen: BoardScreen }) {
  const phone = screen === "phone";
  return (
    <div role="group" aria-label="Drawing designs" className={FRAME}>
      <Dots words />
      <div className="m-3.5">
        <div className="design-box design-stage relative mx-auto" data-width={phone ? 393 : undefined} data-ratio={phone ? 0.65 : 1.6} />
      </div>
      {/* Over the whole card: a phone's stage is too narrow for its words. */}
      <StageLine {...doing} className="absolute inset-x-0 top-0 bottom-11" />
      <div className="h-11" />
    </div>
  );
}
