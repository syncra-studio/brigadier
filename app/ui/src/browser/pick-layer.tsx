import { type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, useEffect, useEffectEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { cx } from "../components/cx";
import { useResting } from "../daemon";
import { ArrowUp } from "../icons";
import { useChips } from "../panel/chips";
import { HOME } from "../shell/tab-store";
import { useBrowserDev } from "./dev";
import { followLayout } from "./follow";
import type { BrowserBounds } from "./layer";
import { useBrowserPage } from "./pages";
import { failed, holdPick, keepPick, pickedOn, pickEsc, pickOff, type Place, placesOf, type Scroll, type Spot, spotAt, takePick, type Taken, wheelOn } from "./pick";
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

/** How long after the last move the pins still look where the page is, in milliseconds. */
const GLIDE_MS = 250;

type Draft = { box: BrowserBounds; scroll: Scroll; name: string; spot: Spot | null; taken: Promise<Taken> };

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

/** What of `box` shows in `within`, null for nothing. */
function shownIn(box: BrowserBounds, within: BrowserBounds): BrowserBounds | null {
  const x = Math.max(box.x, within.x), y = Math.max(box.y, within.y);
  const width = Math.min(box.x + box.width, within.x + within.width) - x, height = Math.min(box.y + box.height, within.y + within.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

const sizeLabel = (box: BrowserBounds, zoom: number) => `${Math.round(box.width / zoom)}×${Math.round(box.height / zoom)}`;

/** The pill under a new pick: its number and name, and "Add a note for the agent…"; Enter keeps it, Esc drops it. */
function NotePill({ at, room, number, title, onSave, onCancel }: { at: BrowserBounds; room: BrowserBounds; number: number; title: ReactNode; onSave: (note: string) => void; onCancel: () => void }) {
  const [text, setText] = useState("");
  // Under the box, else over it, else inside its bottom: always on the page.
  const below = at.y + at.height + PILL_GAP;
  const top = below + PILL_HEIGHT <= room.height ? below : at.y - PILL_GAP - PILL_HEIGHT >= 0 ? at.y - PILL_GAP - PILL_HEIGHT : Math.max(0, room.height - PILL_HEIGHT - PILL_GAP);
  const stop = { onPointerUp: (event: ReactPointerEvent) => event.stopPropagation(), onPointerDown: (event: ReactPointerEvent) => event.stopPropagation() };
  return (
    <div {...stop} data-slot="browser-pick-note" data-left={Math.max(PILL_GAP, Math.min(at.x, room.width - Math.min(PILL_WIDTH, room.width - PILL_GAP * 2) - PILL_GAP))} data-top={top} className="note-at pick-note-box absolute z-40 flex w-mockup-note flex-col gap-1">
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
  const { picking, pickReady, deviceScale } = useBrowserDev(id);
  const page = useBrowserPage(id);
  const scale = (page?.zoom ?? 1) * (deviceScale || 1);
  const session = owner.startsWith(HOME) ? HOME : owner;
  const chips = useChips(session);
  const [bounds, setBounds] = useState<BrowserBounds | null>(null);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [drag, setDrag] = useState<BrowserBounds | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [scroll, setScroll] = useState<Scroll>({ x: 0, y: 0 });
  /** Where what was picked is on screen, by its chip. */
  const [places, setPlaces] = useState<ReadonlyMap<string, Place>>(new Map());
  const frame = useRef<HTMLDivElement>(null);
  const down = useRef<{ x: number; y: number } | null>(null);
  const reading = useRef(false);
  const clicking = useRef(false);
  /** Till when the pins look where the page is; 0: they aren't looking. */
  const gliding = useRef(0);
  // While main's picker starts, the layer covers the page and Esc ends Pick, but nothing asks the page.
  const on = picking && active;

  const picks = chips.flatMap((chip) => (chip.kind === "pick" && chip.pick.tab === id && chip.pick.url === page?.url ? [{ id: chip.id, pick: chip.pick }] : []));

  // Only while its tab is in front: Pick stays on behind another, but lets go of the page.
  useEffect(() => (on ? holdPick(id) : undefined), [on, id]);

  // Drop stale draft/spot if the page navigates while picking.
  useEffect(() => {
    setSpot(null);
    setDraft(null);
  }, [page?.url]);

  // The pins stay on what they were put on as the page moves under them, and for as long as it glides on.
  const known = useEffectEvent(() => picks.flatMap(({ id }) => { const on = pickedOn.get(id); return on ? [{ id, on }] : []; }));
  const follow = async () => {
    const looking = gliding.current > 0;
    gliding.current = performance.now() + GLIDE_MS;
    if (looking) return;
    let last = "";
    try {
      while (performance.now() < gliding.current) {
        const all = known(), now = await placesOf(id, all.map((each) => each.on)), said = JSON.stringify(now);
        if (said !== last) {
          last = said;
          gliding.current = performance.now() + GLIDE_MS;
          setScroll(now.scroll);
          setPlaces(new Map(all.map((each, at) => [each.id, now.places[at] ?? null])));
        }
        await new Promise(requestAnimationFrame);
      }
    } catch {
      // Pick let go of the page.
    }
    gliding.current = 0;
  };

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
      setSpot(null);
      setDrag(null);
      setDraft(null);
      return;
    }
    // Its note has the keyboard while it's written.
    if (!draft) frame.current?.focus({ preventScroll: true });
  }, [on, id, bounds !== null, draft === null]);
  // A pick more or less, or the page's area another size: they are looked for again.
  useEffect(() => void (on && pickReady && follow()), [on, pickReady, id, scale, picks.length, bounds?.width, bounds?.height]);

  const resting = useResting();
  // Esc cancels an open draft first, then exits Pick mode (unless a menu/dialog is open above).
  useEffect(() => {
    if (!on) return;
    const esc = () => {
      if (!draft) return pickOff(id);
      setDraft(null);
    };
    pickEsc.set(id, esc);
    const onKey = (event: KeyboardEvent) => {
      if (resting || event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("[role=menu], [role=dialog], [role=alertdialog], [data-slot=popover-content]")) return;
      if (draft) event.preventDefault();
      esc();
    };
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("keydown", onKey);
      pickEsc.delete(id);
    };
  }, [on, resting, id, draft]);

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
        // Moved by itself, or by its own script.
        if (found && (found.scroll.x !== scroll.x || found.scroll.y !== scroll.y)) void follow();
      },
      (error: unknown) => {
        reading.current = false;
        lost(error);
      },
    );
  };
  /** A pick of what's at a spot, or of a drawn `box` with that at its middle. */
  const begin = (found: Spot | null, drawn?: BrowserBounds) => {
    const box = drawn ?? found?.box;
    if (!box) return;
    const taken = takePick(id, drawn ? null : found!.node, box, bounds);
    // Read at once; a failure shows when the note is kept.
    taken.catch(() => {});
    setDraft({ box, scroll: found?.scroll ?? scroll, name: drawn ? "Area" : found!.name, spot: found, taken });
  };
  const keep = (note: string) => {
    if (!draft) return;
    const { box, scroll: at, spot: on, taken } = draft;
    setDraft(null);
    void taken.then((read) => keepPick(id, read, { box, scroll: at, zoom: scale, room: bounds, spot: on }, note)).catch(failed);
  };

  // On its element, as far as that shows; else, as once its page has loaded again, where it was on the page.
  const onScreen = (chip: string, { box }: PagePick): BrowserBounds | null => {
    const from = pickedOn.get(chip)?.from, now = places.get(chip);
    const size = { width: box.width * scale, height: box.height * scale };
    if (!now) return { x: (box.x - scroll.x) * scale, y: (box.y - scroll.y) * scale, ...size };
    return shownIn(from ? { x: now.box.x + from.x * scale, y: now.box.y + from.y * scale, ...size } : now.box, now.within);
  };
  return createPortal(
    <div
      ref={frame}
      tabIndex={-1}
      data-slot="browser-pick-layer"
      data-peek={peek.get()?.id === id || undefined}
      {...placed(bounds)}
      className="mockup-over pointer-events-auto absolute cursor-crosshair overflow-hidden outline-none"
      onPointerMove={(event) => {
        if (draft || !pickReady) return;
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
        if (draft || !pickReady || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        down.current = local(event);
      }}
      onPointerUp={(event) => {
        const start = down.current;
        down.current = null;
        if (!start || draft || clicking.current) return;
        // From where it lifted, not the last drawn drag: a quick one lifts before it draws.
        const box = dragged(start, local(event)) ?? undefined;
        if (box && (box.width < BOX_LEAST || box.height < BOX_LEAST)) return setDrag(null);
        // What is under the click itself, not the last hover read, which may be of another or not back yet.
        clicking.current = true;
        const at = box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : start;
        void spotAt(id, at.x, at.y).then((found) => {
          clicking.current = false;
          setDrag(null);
          begin(found, box);
        }, (error) => {
          clicking.current = false;
          lost(error);
        });
      }}
      onPointerLeave={() => setSpot(null)}
      onWheel={(event) => {
        if (draft) return;
        const at = local(event);
        wheelOn(id, { ...at, deltaX: event.deltaX, deltaY: event.deltaY });
        setSpot(null);
        void follow();
      }}
    >
      {picks.map(({ id: chip, pick }) => {
        const box = onScreen(chip, pick);
        return box && <Pin key={chip} box={box} number={pickNumber(chips, chip)} note={pick.note} />;
      })}
      {spot && !draft && !drag && (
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
