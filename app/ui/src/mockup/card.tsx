// A set of designs in the thread: one live design on a dotted stage with one row of controls, and the stage while they're drawn.
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { listNames } from "../../../shared/accounts";
import { COMMENT_WORDS, type DesignComment, type DesignPin, designPins } from "../../../shared/chips";
import { type Board, type BoardDesign, type BoardScreen, shownOf } from "../../../shared/mockup";
import type { PageMessage } from "../../../shared/design";
import { asWorker } from "../../../shared/workers";
import { duration } from "../../../shared/words";
import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { useRow } from "../daemon";
import { Plus } from "../icons";
import { Grid } from "../icons/tab";
import { addChip, dropChips, useChips } from "../panel/chips";
import { openTab } from "../shell/tab-store";
import { useSecond } from "../thread/words";
import { designKey, setKey, show, touch, under, useShowing } from "./bridge";
import { ControlRow, isNewest } from "./controls";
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

/** A design's comments: numbered pins at their spots, each opening its words, and the box for a new one, which waits in the composer. */
export function Pins({ session, board, design, live, commenting, active = true, onDone }: PinsProps) {
  const { pins, next } = designPins(board, design, useChips(session));
  const [draft, setDraft] = useState<(Spot & { place: ReturnType<typeof placeOf> }) | null>(null);
  const [words, setWords] = useState("");
  const [open, setOpen] = useState<string | number | null>(null);
  const [inside, setInside] = useState(false);
  const layer = useRef<HTMLDivElement>(null);
  // What had the keyboard goes: Escape and the arrows stay with the designs.
  const clear = () => (setDraft(null), setWords(""), setOpen(null), layer.current?.focus({ preventScroll: true }));
  useEffect(() => void ((commenting && active) || (setDraft(null), setWords(""))), [commenting, active]);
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

type DesignCardProps = { row: string; session: string; board: Board; version: number; title: string; screen: BoardScreen; designs: BoardDesign[]; offline?: boolean; /** Opens them side by side; drafts have none. */ onSide?: (name: string) => void; /** What is still being drawn, under drafts. */ children?: ReactNode };

export function DesignCard({ row, session, board, version, title, screen, designs, offline = false, onSide, children }: DesignCardProps) {
  const feature = board.id ?? 0;
  const set = setKey(session, feature, version);
  const showing = useShowing(set);
  const at = shownOf(designs, showing);
  const design = designs[at]!;
  const [commenting, setCommenting] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLIFrameElement>(null);
  const newest = isNewest(board, design);

  const go = (next: number) => {
    // The frame in use goes inert: the arrows stay with the card.
    if (document.activeElement === live.current) card.current?.focus({ preventScroll: true });
    show(set, designs[(next + designs.length) % designs.length]!.name);
  };
  const press = (key: string) => (key === "Escape" ? setCommenting(false) : go(at + (key === "ArrowLeft" ? -1 : 1)));
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") return setCommenting(false);
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    // They belong to a field or a menu there.
    if ((event.target as HTMLElement).closest("input, [role=menu]") || event.metaKey || event.altKey || event.ctrlKey) return;
    event.preventDefault();
    press(event.key);
  };
  const hear = (message: PageMessage) => {
    if (message.type === "focus") touch(row);
    if (message.type === "key") press(message.key);
    if (message.type === "link") setLink(message.url);
  };

  return (
    <div
      ref={card}
      role="group"
      aria-label={`Designs, ${at + 1} of ${designs.length}: ${design.name}`}
      tabIndex={0}
      data-slot="design-card"
      data-feature={feature}
      data-title={title}
      data-frame={design.frame}
      data-name={design.name}
      onPointerDownCapture={() => touch(row)}
      onPointerDown={(event) => (event.target as HTMLElement).closest("input, button") || card.current?.focus({ preventScroll: true })}
      onKeyDown={onKeyDown}
      className={cx(FRAME, "outline-none focus-visible:focus-ring")}
    >
      <div className="relative p-3.5">
        <Dots />
        <div className="design-stack relative">
          {designs.map((each, index) => {
            const shown = index === at;
            return (
              <div key={each.name} inert={!shown} data-shown={shown || undefined} className="flex w-full justify-center">
                <LiveDesign ref={shown ? live : undefined} session={session} id={designKey(session, feature, each.name)} design={each} screen={screen} offline={offline} onMessage={shown ? hear : undefined}>
                  <Pins session={session} board={board} design={each} live={() => live.current} commenting={commenting && shown && newest} onDone={() => setCommenting(false)} />
                </LiveDesign>
              </div>
            );
          })}
        </div>
      </div>
      <ControlRow
        session={session}
        board={board}
        designs={designs}
        at={at}
        onAt={go}
        commenting={commenting && newest}
        onCommenting={setCommenting}
        offline={offline}
        side={onSide && { tooltip: "Open side by side", icon: <Grid />, onClick: () => onSide(design.name) }}
      >
        {children}
      </ControlRow>
      <AskLink session={session} link={link} onDone={() => setLink(null)} />
    </div>
  );
}

type StageProps = { names: string[]; /** Who draws them, and the board they are drawn on. */ worker?: string | null; board?: Board; /** Why the drawing waits. */ held?: string };

/** What the set's worker does now, as its row says it, and for how long the set has been drawn. */
export function StageLine({ names, worker: id, board, held, className }: StageProps & { className?: string }) {
  const row = useRow(id ?? undefined);
  const worker = row?.worker && asWorker({ ...row, worker: row.worker });
  // Paused or held at a limit, it says so and stands still.
  const still = held ?? (worker && worker.kind !== "working" ? worker.word : undefined);
  const since = board?.stage?.at;
  const now = useSecond(since !== undefined);
  return (
    <div className={cx("flex items-center justify-center gap-1.5 px-4 text-center text-sm", className)}>
      <p role="status" className="min-w-0 truncate">
        {still ? <span className="text-muted-foreground">{still}</span> : <span className="shimmer">{worker?.now ?? `Drawing ${listNames(names) || "the designs"}`}</span>}
      </p>
      {since !== undefined && <span className="shrink-0 text-faint-foreground tabular-nums">{duration(now - since)}</span>}
    </div>
  );
}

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
