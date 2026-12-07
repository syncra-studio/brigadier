// The Mockup tab's floating bar, bottom centre with its drag handle [mockup-rebuild D78]: first the model that draws and
// what it is doing [new flow], then Annotate · Try, neither on at first and one at a time; once notes wait on their pins,
// "N notes on B · Send: new round · ✕" beside them [D76]; with none, on a round of directions all in, Surprise me · None
// of these. A round drawn while notes wait is offered beside them, "Round 3 ready · Show" [D16 flow 23].
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { followLayout } from "../browser/follow";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Kbd } from "../components/kbd";
import { ArrowUp, Pencil, PlayTriangle, Spinner, X } from "../icons";
import { DragDots } from "../icons/note";
import { keysOf } from "../shortcuts";
import { count, listed } from "../../../shared/mockup";
import { noteCount, type Notes } from "./notes";

export type Send = "idle" | "sending" | "failed";
/** Annotate drops pins; Try makes the page live; null, neither: the page shows, inert, and the canvas pans. */
export type Mode = "annotate" | "try" | null;

const MODES = { annotate: { label: "Annotate", icon: Pencil }, try: { label: "Try", icon: PlayTriangle } } as const;

export function Bar({
  model,
  status,
  busy,
  sendLabel,
  asks,
  mode,
  modes,
  onMode,
  notes,
  onNotes,
  send,
  canSend,
  onSend,
  onDiscard,
  ready,
  onShow,
}: {
  /** The model its worker draws with, as its chip names it. */
  model: string | null;
  /** What it is doing now, or where it stands. */
  status: string | null;
  busy: boolean;
  /** Send's words: "Send: new round", or a flow's "Send: redraw". */
  sendLabel: string;
  /** On a round of directions all in, with no notes: ask for others. */
  asks: { surprise: () => void; none: (words: string) => void } | null;
  mode: Mode;
  /** The modes the view offers: Annotate only in the gallery, as only the open variant is live. */
  modes: readonly ("annotate" | "try")[];
  onMode: (mode: Mode) => void;
  notes: Notes;
  onNotes: (notes: Notes) => void;
  send: Send;
  /** Its worker can take them: not stopped. */
  canSend: boolean;
  onSend: () => void;
  /** ✕: the notes go, asked first. */
  onDiscard: () => void;
  /** A newer round drawn while notes wait on an older one: its number. */
  ready: number | null;
  onShow: () => void;
}) {
  const unsent = noteCount(notes);
  // None of these asks what's missing first, in the bar.
  const [none, setNone] = useState<string | null>(null);
  const row = useRef<HTMLDivElement>(null);
  // The row's box in the window while it shows: the bar floats over its middle, at the body's end, so a live page under
  // it (browser/hole.ts) never hides it, and it stays above the page wherever it is dragged.
  const [edge, setEdge] = useState<DOMRect | null>(null);
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    let placed = "";
    return followLayout(
      () => [element],
      () => {
        const r = element.getBoundingClientRect();
        const next = !element.closest("[inert]") && element.checkVisibility({ visibilityProperty: true }) && r.width > 0 ? r : null;
        const key = JSON.stringify(next);
        if (key !== placed) {
          placed = key;
          setEdge(next);
        }
      },
    );
  }, []);
  const [moved, setMoved] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number } | null>(null);
  const grab = (event: ReactPointerEvent<HTMLSpanElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX - moved.x, y: event.clientY - moved.y };
  };
  const pull = (event: ReactPointerEvent) => drag.current && setMoved({ x: event.clientX - drag.current.x, y: event.clientY - drag.current.y });
  // A note with no pin, from a draft of before the canvas, shows in the small field a pin's note uses till sent or discarded.
  const [typed, setTyped] = useState(false);
  const letters = [...new Set(notes.pins.map((pin) => pin.variant))];
  const show = ready !== null && (
    <Button variant="link-blue" size="xs" onClick={onShow}>
      Round {ready} ready · Show
    </Button>
  );
  // The modes stay while notes wait, so Annotate and Try are never out of reach; the notes sit beside them.
  const toggles = modes.map((each) => {
    const { label, icon: Icon } = MODES[each];
    return (
      <Button key={each} variant={mode === each ? "soft" : "ghost"} size="xs" aria-pressed={mode === each} className={mode === each ? undefined : "text-muted-foreground"} onClick={() => onMode(mode === each ? null : each)}>
        <Icon />
        {label}
      </Button>
    );
  });
  let waiting;
  if (unsent) {
    const label = send === "failed" ? "Couldn’t send · Retry" : send === "sending" ? "Sending…" : sendLabel;
    waiting = (
      <>
        {toggles.length > 0 && <span aria-hidden className="mx-1 h-4 w-px bg-border" />}
        <Button variant="ghost" size="xs" aria-expanded={notes.all.trim() ? typed : undefined} disabled={!notes.all.trim()} className="disabled:opacity-100" onClick={() => setTyped(!typed)}>
          {count(unsent)}
          {letters.length > 0 && ` on ${listed(letters)}`}
        </Button>
        {canSend ? (
          <Button variant={send === "failed" ? "soft-destructive" : "default"} size="xs" disabled={send === "sending"} onClick={onSend}>
            {label} {send !== "sending" && <Kbd variant="chip">{keysOf("mockup-send")[0]}</Kbd>}
          </Button>
        ) : (
          <span className="px-2 text-xs text-muted-foreground">Its worker was stopped</span>
        )}
        <TooltipIconButton tooltip="Discard these notes…" size="icon-round" disabled={send === "sending"} onClick={onDiscard}>
          <X />
        </TooltipIconButton>
      </>
    );
  }
  if (!unsent && asks) {
    waiting =
      none !== null ? (
        <form
          className="flex items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            asks.none(none);
            setNone(null);
          }}
        >
          <input autoFocus aria-label="What’s missing?" value={none} onChange={(event) => setNone(event.target.value)} onKeyDown={(event) => event.key === "Escape" && setNone(null)} placeholder="What’s missing? (optional)" className="w-56 bg-transparent px-2 text-sm outline-none" />
          <Button size="xs" type="submit" disabled={send === "sending"}>
            Draw new ones
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setNone(null)}>
            Cancel
          </Button>
        </form>
      ) : (
        <>
          <span aria-hidden className="mx-1 h-4 w-px bg-border" />
          <Button size="xs" variant="ghost" disabled={send === "sending"} onClick={asks.surprise}>
            Surprise me
          </Button>
          <Button size="xs" variant="ghost" disabled={send === "sending"} onClick={() => setNone("")}>
            None of these
          </Button>
        </>
      );
  }
  return (
    <>
      <div ref={row} className="h-14 shrink-0" />
      {edge &&
        createPortal(
          <div className="mockup-over pointer-events-none fixed z-1 flex items-center justify-center" data-left={edge.left} data-top={edge.top} data-width={edge.width} data-height={edge.height}>
            <div data-slot="mockup-bar" data-above-page data-dx={moved.x} data-dy={moved.y} className="mockup-moved pointer-events-auto relative flex items-center gap-0.5 rounded-capsule bg-popover p-1 text-sm shadow-mockup-control">
              <span aria-hidden className="flex h-6 cursor-grab touch-none items-center ps-2 pe-1 text-faint-foreground active:cursor-grabbing" onPointerDown={grab} onPointerMove={pull} onPointerUp={() => (drag.current = null)}>
                <DragDots className="h-3" />
              </span>
              <span role="status" title={status ?? undefined} className="flex max-w-72 min-w-0 items-center gap-2 ps-1.5 pe-2 text-xs">
                {model && (
                  <span className="flex shrink-0 items-center gap-1.5 rounded-capsule bg-fill px-2 py-0.5">
                    <span aria-hidden className={cx("size-1.5 rounded-capsule", busy ? "bg-success" : "bg-faint-foreground")} />
                    {model}
                  </span>
                )}
                {busy && <Spinner className="size-icon-xs shrink-0 animate-spin motion-reduce:animate-none" />}
                <span className={cx("truncate", busy ? "text-foreground" : "text-muted-foreground")}>{status}</span>
              </span>
              {toggles.length > 0 && <span aria-hidden className="mx-1 h-4 w-px bg-border" />}
              {toggles}
              {waiting}
              {show}
              {typed && unsent > 0 && notes.all.trim() && (
                <form
                  data-slot="mockup-note"
                  className="absolute start-1/2 bottom-full mb-2 flex h-mockup-note-input w-mockup-note -translate-x-1/2 items-center gap-2 rounded-capsule bg-popover py-2 ps-4 pe-2 shadow-mockup-control"
                  onSubmit={(event) => { event.preventDefault(); setTyped(false); }}
                >
                  <input
                    autoFocus
                    aria-label="Note with no pin"
                    value={notes.all}
                    disabled={send === "sending"}
                    onChange={(event) => onNotes({ ...notes, all: event.target.value })}
                    onKeyDown={(event) => event.key === "Escape" && setTyped(false)}
                    className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                  />
                  <button type="submit" aria-label="Done" className="flex size-icon-button-sm shrink-0 items-center justify-center rounded-capsule bg-foreground text-background">
                    <ArrowUp className="size-icon-sm" />
                  </button>
                </form>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
