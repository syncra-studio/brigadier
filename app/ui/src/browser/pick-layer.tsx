import { type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { cx } from "../components/cx";
import { ArrowUp } from "../icons";
import { useChips } from "../panel/chips";
import { HOME } from "../shell/tab-store";
import { useBrowserDev } from "./dev";
import { DesignCard, type DesignDraft } from "./pick-design";
import { followLayout } from "./follow";
import type { BrowserBounds } from "./layer";
import { useBrowserPage } from "./pages";
import { describe, failed, keepPick, pickEsc, pickOff, type Scroll, scrollOf, type Spot, spotAt, takePick, type Taken, wheelOn } from "./pick";
import { peek } from "./peek";
import { type PagePick, pickNumber } from "../../../shared/chips";

/** A press that moves less than this is a click (it picks the element), not a drag (it draws a box). */
const CLICK_SLOP = 8;
/** A box smaller than this either way is no box. */
const BOX_LEAST = 12;

/** The note pill's size and its gap from the box, in pixels (its label over theme.css's mockup-note sizes). */
const PILL_HEIGHT = 72;
const PILL_WIDTH = 294;
const PILL_GAP = 10;

type Draft = { box: BrowserBounds; scroll: Scroll; name: string; taken: Promise<Taken> };

const boundsOf = (element: HTMLElement): BrowserBounds => {
  const rect = element.getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
};

const placed = (box: BrowserBounds) => ({ "data-left": box.x, "data-top": box.y, "data-width": box.width, "data-height": box.height });

/** A box outlined in the pins' colour, with its name above it, or below it at the page's top. */
function Outline({ box, label, dashed = false }: { box: BrowserBounds; label?: ReactNode; dashed?: boolean }) {
  return (
    <span aria-hidden {...placed(box)} className={cx("mockup-over pointer-events-none absolute rounded-xs outline-2 outline-mockup-pin", dashed && "outline-dashed")}>
      {label && (
        <span className={cx("absolute left-0 flex items-center gap-1.5 rounded-control bg-mockup-pin px-1.5 py-0.5 text-2xs font-medium whitespace-nowrap text-primary shadow-mockup-pin", box.y < 28 ? "top-full mt-1" : "bottom-full mb-1")}>{label}</span>
      )}
    </span>
  );
}

/** The box from `start` to `at`, once the pointer has gone further than a click. */
function dragged(start: { x: number; y: number }, at: { x: number; y: number }): BrowserBounds | null {
  if (Math.hypot(at.x - start.x, at.y - start.y) <= CLICK_SLOP) return null;
  return { x: Math.min(at.x, start.x), y: Math.min(at.y, start.y), width: Math.abs(at.x - start.x), height: Math.abs(at.y - start.y) };
}

const sizeLabel =(box: BrowserBounds, zoom: number) => `${Math.round(box.width / zoom)}×${Math.round(box.height / zoom)}`;

/** The pill under a new pick: its number and name, and "Add a note for the agent…"; Enter keeps it, Esc drops it. */
function NotePill({ at, room, number, title, onSave, onCancel }: { at: BrowserBounds; room: BrowserBounds; number: number; title: ReactNode; onSave: (note: string) => void; onCancel: () => void }) {
  const [text, setText] = useState("");
  // Under the box, else over it, else inside its bottom: always on the page.
  const below = at.y + at.height + PILL_GAP;
  const top = below + PILL_HEIGHT <= room.height ? below : at.y - PILL_GAP - PILL_HEIGHT >= 0 ? at.y - PILL_GAP - PILL_HEIGHT : Math.max(0, room.height - PILL_HEIGHT - PILL_GAP);
  const stop = { onPointerUp: (event: ReactPointerEvent) => event.stopPropagation(), onPointerDown: (event: ReactPointerEvent) => event.stopPropagation() };
  return (
    <div {...stop} data-slot="browser-pick-note" data-left={Math.max(PILL_GAP, Math.min(at.x, room.width - Math.min(PILL_WIDTH, room.width - PILL_GAP * 2) - PILL_GAP))} data-top={top} className="note-at pick-note-box absolute z-10 flex w-mockup-note flex-col gap-1">
      <span className="flex items-center gap-1.5 self-start rounded-control bg-mockup-pin px-1.5 py-0.5 text-2xs font-medium text-primary shadow-mockup-pin">
        <span className="font-bold">{number}</span>
        {title}
      </span>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSave(text.trim());
        }}
        className="glass flex h-mockup-note-input cursor-auto items-center gap-2 rounded-capsule py-2 ps-4 pe-2 text-foreground"
      >
        <input
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- the pill opens because the user picked to write in it
          autoFocus
          aria-label="Note"
          placeholder="Add a note for the agent…"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        <button type="submit" aria-label="Keep pick" className="flex size-icon-button-sm shrink-0 cursor-pointer items-center justify-center rounded-capsule bg-primary text-primary-fg hover:bg-primary-hover focus-visible:focus-ring">
          <ArrowUp className="size-icon-sm" />
        </button>
      </form>
    </div>
  );
}

/** A waiting pick's numbered drop at its box's top left, its box dashed, as the Mockup tab's pins. */
function Pin({ box, number, note }: { box: BrowserBounds; number: number; note: string }) {
  return (
    <>
      <Outline box={box} dashed />
      <span
        title={note}
        data-left={box.x}
        data-top={box.y}
        className="note-at absolute flex size-mockup-marker -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-mockup-pin bg-mockup-pin text-2xs leading-none font-bold text-primary shadow-mockup-pin"
      >
        {number}
      </span>
    </>
  );
}

/**
 * Pick's layer over tab `id`'s page, drawn in the app above it as the agent's shield is (overlay.ts), so the page never
 * sees it: the element under the pointer outlined and named, a click picks it, a drag draws a box, then the note pill;
 * the picks waiting in the chat show as numbered pins. The wheel still scrolls the page.
 */
export function PickLayer({ id, owner, area, active }: { id: string; owner: string; area: RefObject<HTMLElement | null>; active: boolean }) {
  const { picking, pickReady, deviceScale, mode } = useBrowserDev(id);
  const page = useBrowserPage(id);
  const scale = (page?.zoom ?? 1) * (deviceScale || 1);
  const session = owner.startsWith(HOME) ? HOME : owner;
  const chips = useChips(session);
  const [bounds, setBounds] = useState<BrowserBounds | null>(null);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [drag, setDrag] = useState<BrowserBounds | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [design, setDesign] = useState<DesignDraft | null>(null);
  const [scroll, setScroll] = useState<Scroll>({ x: 0, y: 0 });
  const frame = useRef<HTMLDivElement>(null);
  const down = useRef<{ x: number; y: number } | null>(null);
  const reading = useRef(false);
  const clicking = useRef(false);
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined);
  // While main's picker starts, the layer covers the page and Esc and Done end Pick, but nothing asks the page.
  const on = picking && active;

  // Release the debugger when switching away from this tab so background tabs never keep CDP attached.
  useEffect(() => {
    if (!active && picking) pickOff(id);
  }, [active, picking, id]);

  // Drop stale draft/spot if the page navigates while picking.
  useEffect(() => {
    setSpot(null);
    setDraft(null);
    setDesign(null);
  }, [page?.url]);

  // Switching between Comment and Design drops what either had open.
  useEffect(() => {
    setDraft(null);
    setDesign(null);
  }, [mode]);

  // Over the page's area, wherever it goes; not while the tab is behind another or under a dialog.
  useEffect(() => {
    const element = area.current;
    if (!on || !element) return setBounds(null);
    const place = () => {
      const box = boundsOf(element);
      setBounds(!element.closest("[inert]") && box.width > 0 && box.height > 0 ? box : null);
    };
    return followLayout(() => [element], place);
  }, [on, area]);

  useEffect(() => {
    if (!on) {
      clearTimeout(settle.current);
      setSpot(null);
      setDrag(null);
      setDraft(null);
      setDesign(null);
      return;
    }
    frame.current?.focus({ preventScroll: true });
    if (pickReady) void scrollOf(id).then(setScroll, () => {});
    return () => clearTimeout(settle.current);
  }, [on, pickReady, id, bounds !== null]);

  // Esc cancels an open draft first, then exits Pick mode (unless a menu/dialog is open above).
  useEffect(() => {
    if (!on) return;
    const esc = () => {
      if (!draft && !design) return pickOff(id);
      setDraft(null);
      setDesign(null);
    };
    pickEsc.set(id, esc);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("[role=menu], [role=dialog], [role=alertdialog], [data-slot=popover-content]")) return;
      if (draft || design) event.preventDefault();
      esc();
    };
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("keydown", onKey);
      pickEsc.delete(id);
    };
  }, [on, id, draft, design]);

  // The tab goes: Pick lets go of its page.
  useEffect(() => () => pickOff(id), [id]);

  const layer = document.getElementById("brigadier-agent-layer");
  if (!on || !bounds || !layer) return null;

  const local = (event: { clientX: number; clientY: number }) => ({ x: event.clientX - bounds.x, y: event.clientY - bounds.y });
  const lost = (error: unknown) => {
    pickOff(id);
    failed(error);
  };
  const look = (at: { x: number; y: number }) => {
    if (reading.current) return;
    reading.current = true;
    void spotAt(id, at.x, at.y).then(
      (found) => {
        reading.current = false;
        setSpot(found);
        if (found) setScroll(found.scroll);
      },
      (error: unknown) => {
        reading.current = false;
        lost(error);
      },
    );
  };
  const begin = (box: BrowserBounds, name: string, node: number | null, at = scroll) => {
    const taken = takePick(id, node, box, bounds);
    // Read at once; a failure shows when the note is kept.
    taken.catch(() => {});
    setDraft({ box, scroll: at, name, taken });
  };
  const designOf = (found: Spot) => {
    const picked = describe(id, found.node);
    // Read at once, as it was before any edit; a failure shows when the edit is added.
    picked.catch(() => {});
    setDraft(null);
    setDesign({ node: found.node, name: found.name, box: found.box, scroll: found.scroll, picked });
  };
  const keep = (note: string) => {
    if (!draft) return;
    const { box, scroll: at, taken } = draft;
    setDraft(null);
    void taken.then((read) => keepPick(id, read, { box, scroll: at, zoom: scale, room: bounds }, note)).catch(failed);
  };

  const picks = chips.flatMap((chip) => (chip.kind === "pick" && chip.pick.tab === id && chip.pick.url === page?.url ? [{ id: chip.id, pick: chip.pick }] : []));
  const onScreen = (pick: PagePick): BrowserBounds => ({ x: (pick.box.x - scroll.x) * scale, y: (pick.box.y - scroll.y) * scale, width: pick.box.width * scale, height: pick.box.height * scale });
  return createPortal(
    <div
      ref={frame}
      tabIndex={-1}
      data-slot="browser-pick-layer"
      data-peek={peek.get()?.id === id || undefined}
      {...placed(bounds)}
      className="mockup-over pointer-events-auto absolute cursor-crosshair overflow-hidden outline-none"
      onPointerMove={(event) => {
        if (draft || design || !pickReady) return;
        const at = local(event);
        const start = down.current;
        const box = start && dragged(start, at);
        if (box) {
          setSpot(null);
          setDrag(box);
          return;
        }
        if (!start) look(at);
      }}
      onPointerDown={(event) => {
        if (draft || design || !pickReady || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        down.current = local(event);
      }}
      onPointerUp={(event) => {
        const start = down.current;
        down.current = null;
        if (!start || draft || design || clicking.current) return;
        // From where it lifted, not the last drawn drag: a quick one lifts before it draws.
        const box = dragged(start, local(event));
        if (box) {
          setDrag(null);
          if (box.width >= BOX_LEAST && box.height >= BOX_LEAST) begin(box, "Area", null);
          return;
        }
        // What is under the click itself, not the last hover read, which may be of another or not back yet.
        clicking.current = true;
        void spotAt(id, start.x, start.y).then((found) => {
          clicking.current = false;
          if (!found) return;
          setScroll(found.scroll);
          if (mode === "design") designOf(found);
          else begin(found.box, found.name, found.node, found.scroll);
        }, (error) => {
          clicking.current = false;
          lost(error);
        });
      }}
      onPointerLeave={() => setSpot(null)}
      onWheel={(event) => {
        if (draft || design) return;
        const at = local(event);
        wheelOn(id, { ...at, deltaX: event.deltaX, deltaY: event.deltaY });
        setSpot(null);
        clearTimeout(settle.current);
        settle.current = setTimeout(() => void scrollOf(id).then(setScroll, () => {}), 180);
      }}
    >
      {picks.map(({ id: chip, pick }) => (
        <Pin key={chip} box={onScreen(pick)} number={pickNumber(chips, chip)} note={pick.note} />
      ))}
      {spot && !draft && !design && !drag && (
        <Outline
          box={spot.box}
          label={
            <>
              <span className="font-mono">{spot.name}</span>
              <span className="tabular-nums">{sizeLabel(spot.box, scale)}</span>
            </>
          }
        />
      )}
      {drag && <Outline box={drag} label={sizeLabel(drag, scale)} />}
      {design && (
        <>
          <Outline box={design.box} />
          <DesignCard
            key={design.node}
            id={id}
            draft={design}
            room={bounds}
            zoom={scale}
            number={chips.filter((chip) => chip.kind === "pick").length + 1}
            onBox={(box) => setDesign((was) => was && { ...was, box })}
            onClose={() => setDesign(null)}
          />
        </>
      )}
      {draft && (
        <>
          <Outline box={draft.box} />
          <NotePill
            at={draft.box}
            room={bounds}
            number={chips.filter((chip) => chip.kind === "pick").length + 1}
            title={draft.name === "Area" ? "Area" : <span className="font-mono">{draft.name}</span>}
            onSave={keep}
            onCancel={() => setDraft(null)}
          />
        </>
      )}
    </div>,
    layer,
  );
}
