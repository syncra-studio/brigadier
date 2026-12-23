// A set of designs in the thread: one live design on a dotted stage with one row of controls, and the stage while they're drawn.
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import type { Board, BoardDesign, BoardPin, BoardScreen } from "../../../shared/mockup";
import type { PageMessage } from "../../../shared/design";
import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { ArrowUp, Check } from "../icons";
import { Grid } from "../icons/tab";
import { openTab } from "../shell/tab-store";
import { act } from "./acts";
import { designKey, show, touch, under, useShowing } from "./bridge";
import { ControlRow, isNewest } from "./controls";
import { LiveDesign } from "./frame";

/** A spot on a design, as parts of its width and height. */
type Spot = { x: number; y: number };
const PIN = "design-pin absolute flex size-6 -translate-y-full items-center justify-center rounded-mockup-pin bg-mockup-pin text-xs font-semibold text-foreground shadow-mockup-pin";
/** What opens beside a pin is this wide, its gap included. */
const BESIDE = 296;

/** A design's comments: numbered pins at their spots, each opening its words, and the box for a new one. */
export function Pins({ pins, next, commenting, onDone, onSend }: { pins: (BoardPin & Spot)[]; next: number; commenting: boolean; onDone: () => void; onSend: (spot: Spot, at: { x: number; y: number }, words: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState<(Spot & { at: { x: number; y: number } }) | null>(null);
  const [words, setWords] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  // Sent, till the board has it.
  const [sending, setSending] = useState<(Spot & { words: string }) | null>(null);
  const [inside, setInside] = useState(false);
  const drop = () => (setDraft(null), setWords(""), onDone());
  useEffect(() => void (commenting || (setDraft(null), setWords(""))), [commenting]);
  const fit = (el: Element, x: number) => setInside(x + BESIDE > (el.closest("[data-room]") ?? document.documentElement).getBoundingClientRect().right);
  const send = async () => {
    const text = words.trim();
    if (!draft || !text) return;
    setSending({ ...draft, words: text });
    drop();
    await onSend(draft, draft.at, text);
    setSending(null);
  };
  const opened = pins.find((each) => each.n === open);
  return (
    <div
      className={cx("absolute inset-0 z-10", commenting ? "cursor-crosshair" : "pointer-events-none")}
      onClick={(event) => {
        if (!commenting || event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        const at = { x: event.clientX - box.left, y: event.clientY - box.top };
        setOpen(null);
        fit(event.currentTarget, event.clientX);
        setDraft({ x: at.x / box.width, y: at.y / box.height, at });
      }}
    >
      {pins.map((each) => (
        <button key={each.n} type="button" data-x={each.x} data-y={each.y} aria-expanded={open === each.n} aria-label={`Comment ${each.n}: ${each.text}`} onClick={(event) => (fit(event.currentTarget, event.currentTarget.getBoundingClientRect().left), setOpen(open === each.n ? null : each.n))} className={cx(PIN, "pointer-events-auto cursor-pointer focus-visible:focus-ring", each.state === "done" && "opacity-60")}>
          {each.state === "done" ? <Check className="size-icon-xs" /> : each.n}
        </button>
      ))}
      {opened && <p data-x={opened.x} data-y={opened.y} data-inside={inside || undefined} className="design-beside pointer-events-auto absolute z-30 w-60 rounded-panel border border-popover-edge bg-popover px-3.5 py-2.5 text-label shadow-raised animate-fade-in">{opened.text}</p>}
      {(sending ?? draft) && <span aria-hidden data-x={(sending ?? draft)!.x} data-y={(sending ?? draft)!.y} className={cx(PIN, "pointer-events-none")}>{next}</span>}
      {draft && (
        <form
          onSubmit={(event) => (event.preventDefault(), void send())}
          onKeyDown={(event) => (event.stopPropagation(), event.key === "Escape" && drop())}
          data-x={draft.x}
          data-y={draft.y}
          data-inside={inside || undefined}
          className="design-beside absolute z-30 flex h-11 w-64 cursor-default items-center rounded-capsule border border-popover-edge bg-popover ps-4 pe-2 shadow-raised animate-fade-in"
        >
          <input autoFocus aria-label="Your comment" placeholder="What should change here?" value={words} onChange={(event) => setWords(event.target.value)} className="min-w-0 flex-1 bg-transparent text-label outline-none placeholder:text-faint-foreground" />
          <Button type="submit" size={null} variant={null} disabled={!words.trim()} aria-label="Send comment" className={cx("flex size-7 rounded-capsule transition-colors", words.trim() ? "bg-foreground text-background" : "bg-fill-hover text-foreground")}><ArrowUp className="size-icon-sm" /></Button>
        </form>
      )}
    </div>
  );
}

const Dots = () => <div aria-hidden className="design-dots pointer-events-none absolute inset-0" />;

type DesignCardProps = { row: string; session: string; board: Board; version: number; title: string; screen: BoardScreen; designs: BoardDesign[]; offline?: boolean; onSide: () => void };

export function DesignCard({ row, session, board, version, title, screen, designs, offline = false, onSide }: DesignCardProps) {
  const feature = board.id ?? 0;
  const set = `${session}:${feature}:${version}`;
  const showing = useShowing(set);
  const at = Math.max(0, designs.findIndex((each) => each.name === showing));
  const design = designs[at]!;
  const [commenting, setCommenting] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLIFrameElement>(null);
  const newest = isNewest(board, design);

  const go = (next: number) => {
    setCommenting(false);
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
  const comment = async (spot: Spot, on: { x: number; y: number }, text: string) => {
    const name = await under(live.current, on.x, on.y);
    return act(session, { verb: "pin", frame: design.frame, x: Math.round(spot.x * design.w), y: Math.round(spot.y * design.h), el: name ? { frame: design.frame, name, selector: "" } : null, text });
  };
  const pinsOf = (each: BoardDesign) => board.pins.filter((pin) => pin.frame === each.frame).map((pin) => ({ ...pin, x: pin.x / (each.w || 1), y: pin.y / (each.h || 1) }));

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
      className="relative outline-none"
    >
      <Dots />
      <div className="design-stack relative my-3.5">
        {designs.map((each, index) => {
          const shown = index === at;
          return (
            <div key={each.name} inert={!shown} data-shown={shown || undefined} className="flex w-full justify-center">
              <LiveDesign ref={shown ? live : undefined} session={session} id={designKey(session, feature, each.name)} design={each} screen={screen} offline={offline} onMessage={shown ? hear : undefined}>
                <Pins pins={pinsOf(each)} next={Math.max(0, ...board.pins.map((pin) => pin.n)) + 1} commenting={commenting && shown && newest} onDone={() => setCommenting(false)} onSend={comment} />
              </LiveDesign>
            </div>
          );
        })}
      </div>
      <ControlRow
        session={session}
        board={board}
        designs={designs}
        at={at}
        onAt={go}
        commenting={commenting}
        onCommenting={setCommenting}
        offline={offline}
        side={{ tooltip: "Open side by side", icon: <Grid />, onClick: onSide }}
      />
      <ConfirmDialog
        open={link !== null}
        onOpenChange={(open) => open || setLink(null)}
        title={link && "Open this link?"}
        description={<span className="break-all">{link}</span>}
        confirm="Open"
        onConfirm={() => (openTab(session, "browser", link!), setLink(null))}
      />
    </div>
  );
}

const DRAWING = ["Reading your app’s colors and type", "Sketching the layouts", "Drawing the art", "Checking every tap"];

/** The place the designs come to, while they're drawn: as tall as their card. `held`: why the drawing waits. */
export function Stage({ screen, held }: { screen: BoardScreen; held?: string }) {
  const [said, setSaid] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSaid((was) => Math.min(was + 1, DRAWING.length - 1)), 1100);
    return () => clearInterval(timer);
  }, []);
  return (
    <div role="group" aria-label="Drawing designs" className="relative">
      <Dots />
      <div className="design-box relative mx-auto my-3.5" data-width={screen === "phone" ? 360 : undefined} data-ratio={screen === "phone" ? 0.65 : 1.6}>
        <p role="status" className="absolute inset-0 flex items-center justify-center text-sm">
          {held ? <span className="text-muted-foreground">{held}</span> : <span key={said} className="shimmer animate-fade-in" data-shimmer="">{DRAWING[said]}</span>}
        </p>
      </div>
      <div className="h-8.5" />
    </div>
  );
}
