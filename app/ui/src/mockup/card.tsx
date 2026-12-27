// What goes with a design: its comments, its links, and what its worker does.
import { useEffect, useRef, useState } from "react";

import { COMMENT_WORDS, type DesignComment, type DesignPin, designPins } from "../../../shared/chips";
import { type Board, type BoardDesign, roundOfDesign } from "../../../shared/mockup";
import { asWorker } from "../../../shared/workers";
import { duration } from "../../../shared/words";
import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { useRow } from "../daemon";
import { Plus } from "../icons";
import { addChip, dropChips, useChips } from "../panel/chips";
import { openTab } from "../shell/tab-store";
import { useSecond } from "../thread/words";
import { designKey, under } from "./bridge";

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

/** What the designs' worker does now, and what it says where it stands still: paused, or held at a limit. */
export function useDrawer({ worker: id, held }: { worker?: string; /** Why the drawing waits. */ held?: string }) {
  const row = useRow(id);
  const worker = row?.worker && asWorker({ ...row, worker: row.worker });
  return { step: row?.worker?.drawing, still: held ?? (worker && worker.kind !== "working" ? worker.word : undefined) };
}

/** For how long it has been worked on. */
export function Since({ at }: { at: number }) {
  const now = useSecond(true);
  return <span className="shrink-0 text-faint-foreground tabular-nums">{duration(now - at)}</span>;
}
