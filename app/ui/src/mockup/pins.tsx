// Numbered pin annotations on a mockup frame or Compare card — exact look and behaviour of
// Brigadier's mockup Annotate layer: ghost pin under the pointer, click drops a numbered teardrop
// pin with its floating "Add a comment…" pill, and clicking any pin opens it to edit or delete.
import { type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject, useLayoutEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ArrowUp, Trash } from "../icons";
import { capturePinCrop, markerNumber, type MockupPin, notePlacement, pointIn, tokenPx } from "./notes";
import { anchorAt, type LiveFrame, usePinPlaces } from "./places";

const CLICK_SLOP = 8;

const at = (point: { x: number; y: number }) => ({ "data-x": point.x, "data-y": point.y });

/**
 * The pins on one mockup option (in Compare or open live preview) and, while Annotate is on, the
 * layer that captures clicks and drops numbered pins. Saved pins remain clickable to edit even when
 * Annotate is toggled off.
 */
export function PinLayer({
  variant,
  picture,
  live = null,
  pins,
  annotating,
  onPins,
}: {
  variant: string;
  picture?: string | null;
  /** The live page under it, whose pins move with what they're on. */
  live?: LiveFrame | null;
  pins: readonly MockupPin[];
  annotating: boolean;
  onPins: (change: (pins: MockupPin[]) => MockupPin[]) => void;
}) {
  const own = pins.filter((pin) => pin.variant === variant);
  const [draft, setDraft] = useState<{ x: number; y: number } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const down = useRef<{ x: number; y: number; crop: Promise<Blob | null> } | null>(null);
  const pendingCrop = useRef<Promise<Blob | null> | null>(null);
  const pendingAnchor = useRef<ReturnType<typeof anchorAt> | null>(null);
  const layer = useRef<HTMLDivElement>(null);
  const latest = useRef(onPins);
  latest.current = onPins;
  const { placeOf, seed } = usePinPlaces(live, own, (id, anchor) =>
    onPins((current) => current.map((pin) => (pin.id === id ? { ...pin, anchor } : pin))),
  );
  // An open note keeps where its pin was last in sight, so typing survives a scroll.
  const opened = useRef({ x: 0, y: 0 });
  // Closes the open note for another one, keeping what was typed in it.
  const leave = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => entry && setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    if (layer.current) observer.observe(layer.current);
    return () => observer.disconnect();
  }, []);

  if (!annotating && draft) setDraft(null);
  if (!annotating && hover) setHover(null);

  const local = (event: ReactPointerEvent) => {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: event.clientX - box.left,
      y: event.clientY - box.top,
      width: box.width,
      height: box.height,
      left: box.left,
      top: box.top,
    };
  };

  return (
    <div
      ref={layer}
      data-slot="mockup-pins"
      className={cx(
        "@container absolute inset-0 z-10",
        annotating ? "pointer-events-auto cursor-none select-none" : "pointer-events-none",
      )}
      onPointerMove={
        annotating
          ? (event) => {
              const p = local(event);
              // Over a note or a pin there's nothing to drop.
              setHover(event.target === event.currentTarget ? pointIn(p, p) : null);
            }
          : undefined
      }
      // A click here leaves the typing in the open note.
      onMouseDown={(event) => event.preventDefault()}
      onPointerLeave={annotating ? () => setHover(null) : undefined}
      onPointerDown={
        annotating
          ? (event) => {
              if (event.button !== 0 || event.target !== event.currentTarget) return;
              const p = local(event);
              // Start capturing live pixels before pointerUp opens the draft pin and comment pill.
              down.current = { x: p.x, y: p.y, crop: capturePinCrop(p, p, picture) };
            }
          : undefined
      }
      onPointerUp={
        annotating
          ? (event) => {
              const start = down.current;
              down.current = null;
              if (!start || event.target !== event.currentTarget) return;
              const end = local(event);
              if (Math.hypot(end.x - start.x, end.y - start.y) > CLICK_SLOP) return;
              event.stopPropagation();
              // The open note saves with its own crop and anchor, before this one's take their place.
              leave.current?.();
              const point = pointIn(end, end);
              pendingCrop.current = start.crop;
              pendingAnchor.current = live && anchorAt(live, point);
              setDraft(point);
            }
          : undefined
      }
    >
      {own.map((pin) => {
        const place = placeOf(pin);
        return (
          place && (
            <Marker
              key={pin.id}
              at={place}
              number={markerNumber(pins, pin)}
              label={`Edit comment ${markerNumber(pins, pin)}`}
              selected={editing === pin.id}
              onClick={() => {
                if (editing === pin.id) return;
                leave.current?.();
                setEditing(pin.id);
              }}
            />
          )
        );
      })}

      {draft && <Marker at={draft} number={pins.length + 1} label="New comment" selected fresh />}
      {annotating && hover && !draft && !editing && <Marker at={hover} label="" ghost />}

      {draft && (
        <NoteBox
          key={`${draft.x}:${draft.y}`}
          at={draft}
          surface={size}
          leave={leave}
          onCancel={() => {
            setDraft(null);
            pendingCrop.current = null;
            pendingAnchor.current = null;
          }}
          onSave={(text) => {
            const id = crypto.randomUUID();
            const cropPromise = pendingCrop.current;
            const anchorPromise = pendingAnchor.current;
            pendingCrop.current = null;
            pendingAnchor.current = null;
            onPins((current) => [...current, { id, variant, ...draft, text }]);
            seed(id, draft);
            setDraft(null);
            void anchorPromise?.then(
              (on) => on && latest.current((current) => current.map((pin) => (pin.id === id ? { ...pin, ...on } : pin))),
            );
            void cropPromise?.then(
              (crop) => crop && latest.current((current) => current.map((pin) => (pin.id === id ? { ...pin, crop } : pin))),
            );
          }}
        />
      )}

      {editing &&
        (() => {
          const pin = own.find((entry) => entry.id === editing);
          if (pin) opened.current = placeOf(pin) ?? opened.current;
          return (
            pin && (
              <NoteBox
                key={pin.id}
                at={opened.current}
                surface={size}
                leave={leave}
                initial={pin.text}
                onCancel={() => setEditing(null)}
                onDelete={() => {
                  onPins((current) => current.filter((entry) => entry.id !== pin.id));
                  setEditing(null);
                }}
                onSave={(text) => {
                  onPins((current) => current.map((entry) => (entry.id === pin.id ? { ...entry, text } : entry)));
                  setEditing(null);
                }}
              />
            )
          );
        })()}
    </div>
  );
}

/** A note's pin: a numbered teardrop marker pointing at its place on the mockup. */
function Marker({
  at: point,
  number,
  label,
  selected = false,
  ghost = false,
  fresh = false,
  onClick,
}: {
  at?: { x: number; y: number };
  number?: number;
  label: string;
  selected?: boolean;
  ghost?: boolean;
  /** Not saved yet, so it stays out of pictures, as its note does. */
  fresh?: boolean;
  onClick?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}) {
  const className = cx(
    "mockup-at absolute flex size-mockup-marker shrink-0 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-mockup-pin bg-mockup-pin text-2xs leading-none font-bold text-foreground shadow-mockup-pin transition-transform duration-150 ease-enter motion-reduce:transition-none",
    selected && "scale-105",
    fresh && "in-data-mockup-shot:opacity-0",
    ghost ? "pointer-events-none opacity-70" : "pointer-events-auto",
    onClick && "cursor-pointer hover:scale-105",
  );
  const place = point ? at(point) : undefined;
  if (ghost) return <span aria-hidden className={className} {...place} />;
  return onClick ? (
    <button
      type="button"
      aria-label={label}
      className={className}
      {...place}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onClick(event);
      }}
    >
      {number}
    </button>
  ) : (
    <span aria-label={label} className={className} {...place}>
      {number}
    </span>
  );
}

/**
 * The note box beside a pin: a one-line "Add a comment…" pill for a new note (Enter adds it,
 * Escape drops it), or a card to edit or delete a saved one (⌘↩ saves).
 */
function NoteBox({
  at: point,
  surface,
  initial,
  leave,
  onSave,
  onCancel,
  onDelete,
}: {
  at: { x: number; y: number };
  surface: { width: number; height: number };
  initial?: string;
  leave: RefObject<(() => void) | null>;
  onSave: (text: string) => void;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const [text, setText] = useState(initial ?? "");
  const editing = initial !== undefined;
  const box = {
    width: tokenPx("--spacing-mockup-note"),
    height: tokenPx(editing ? "--spacing-mockup-note-edit" : "--spacing-mockup-note-input"),
  };
  const gap = tokenPx("--spacing-mockup-marker") / 2 + tokenPx("--spacing-mockup-marker-gap");
  const place = notePlacement(
    { x: point.x * surface.width, y: point.y * surface.width },
    box,
    surface,
    gap,
    tokenPx("--spacing") * 2,
  );
  const placed = { "data-left": place.left, "data-top": place.top };
  const save = () => {
    if (text.trim()) onSave(text.trim());
  };
  useLayoutEffect(() => {
    const close = () => (text.trim() && text.trim() !== initial ? save() : onCancel());
    leave.current = close;
    return () => {
      if (leave.current === close) leave.current = null;
    };
  });
  const stop = {
    onPointerUp: (event: ReactPointerEvent) => event.stopPropagation(),
    onPointerDown: (event: ReactPointerEvent) => event.stopPropagation(),
    onMouseDown: (event: ReactMouseEvent) => event.stopPropagation(),
    onClick: (event: ReactMouseEvent) => event.stopPropagation(),
    onKeyDown: (event: ReactKeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onCancel();
    },
    // One note is open at a time: another card's takes its place.
    onBlur: ({ currentTarget, relatedTarget }: ReactFocusEvent) => {
      const next = relatedTarget?.closest("[data-slot=mockup-note]");
      if (next && next !== currentTarget) leave.current?.();
    },
  };

  if (!editing) {
    return (
      <form
        {...stop}
        data-slot="mockup-note"
        {...placed}
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
        className="note-at pointer-events-auto absolute z-20 flex in-data-mockup-shot:opacity-0 h-mockup-note-input w-mockup-note cursor-auto items-center gap-2 rounded-capsule bg-popover py-2 ps-4 pe-2 text-foreground shadow-mockup-control"
      >
        <input
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- opens right after the user drops a pin
          autoFocus
          aria-label="Comment"
          placeholder="Add a comment…"
          value={text}
          onChange={(event) => setText(event.target.value)}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        {text.trim() && (
          <button
            type="submit"
            aria-label="Add comment"
            className="flex size-icon-button-sm shrink-0 items-center justify-center rounded-capsule bg-foreground text-background"
          >
            <ArrowUp className="size-icon-sm" />
          </button>
        )}
      </form>
    );
  }

  return (
    <div
      {...stop}
      data-slot="mockup-note"
      {...placed}
      className="note-at pointer-events-auto absolute z-20 flex in-data-mockup-shot:opacity-0 h-mockup-note-edit w-mockup-note cursor-auto flex-col overflow-hidden rounded-xl bg-popover text-foreground shadow-mockup-control"
    >
      <textarea
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- opens right after the user clicks a pin
        autoFocus
        aria-label="Comment"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            event.stopPropagation();
            save();
          }
        }}
        className="min-h-0 flex-1 resize-none bg-transparent px-4 pt-3 text-sm outline-none"
      />
      <div className="flex shrink-0 items-center gap-1.5 py-2 ps-2 pe-3">
        <Button variant="ghost" size="icon-sm" aria-label="Delete comment" onClick={onDelete}>
          <Trash />
        </Button>
        <div className="flex-1" />
        <Button variant="outline" size="xs" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="xs" disabled={!text.trim()} onClick={save}>
          Save
        </Button>
      </div>
    </div>
  );
}
