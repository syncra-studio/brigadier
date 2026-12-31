import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Segmented } from "../components/segmented";
import { Moon, Plus, X } from "../icons";
import { Sun } from "../icons/composer";
import { drawnAs, fresh, hex, NAMED, parse, placeOf, rgbOf, settle, shellAt, sideOf, spot, touched, turn } from "../sidebar/look";
import type { Look, Shade, Side } from "../../../shared/spaces";
import { Failed } from "./parts";

/*
 * The colour a space wears: a ready one in a press, then as far from it as wanted, the window wearing it all the while.
 */

type OnLook = (look: Look) => void;
type Inner = { look: Look; /** Which of its colours is in hand. */ at: number; onAt: (at: number) => void; onLook: OnLook };
const paint = (colour: Shade) => hex(drawnAs(colour));
/** The colour in hand for another: no longer a ready one. */
const swap = (look: Look, at: number, colour: Shade): Look => ({ ...look, named: null, colours: look.colours.with(at, colour) });

/** The field on one side, worked out once, with a grain under a step deep so no band shows. */
const [W, H] = [184, 140];
const drawn: Partial<Record<Side, ImageData>> = {};
function draw(side: Side): ImageData {
  const image = new ImageData(W, H);
  for (let i = 0; i < W * H; i++) {
    const grain = (Math.random() - 0.5) * 1.6;
    const [r, g, b] = rgbOf(spot(side, (i % W) / W, Math.floor(i / W) / (H - 1)));
    image.data.set([r + grain, g + grain, b + grain, 255], i * 4);
  }
  return image;
}
function Ground({ side, shown }: { side: Side; shown: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => canvas.current?.getContext("2d")?.putImageData((drawn[side] ??= draw(side)), 0, 0), [side]);
  return <canvas ref={canvas} aria-hidden width={W} height={H} className={cx("look-field absolute inset-0 size-full rounded-surface", !shown && "opacity-0")} />;
}

const between = (value: number, high = 1) => Math.min(high, Math.max(0, value));

/** Any colour: each of the look's own is a pin, dragged or stepped by the arrow keys to where it should be. */
function Field({ look, at, onAt, onLook }: Inner) {
  const [held, setHeld] = useState(false);
  const { side, colours } = look;
  const places = colours.map((each) => placeOf(side, each));
  const move = (event: PointerEvent<HTMLElement>, press = false) => {
    const box = event.currentTarget.getBoundingClientRect();
    const [px, py] = [event.clientX - box.left, event.clientY - box.top];
    // A press on another pin takes that one in hand.
    const near = press ? places.findIndex(({ x, v }) => Math.hypot(x * box.width - px, v * box.height - py) < 18) : -1;
    if (near >= 0) return onAt(near);
    onLook(swap(look, at, spot(side, between(px / box.width, 0.999), between(py / box.height), places[at]!.bright)));
  };
  const step = (event: KeyboardEvent) => {
    const [dx, dy] = { ArrowLeft: [-0.01, 0], ArrowRight: [0.01, 0], ArrowUp: [0, -0.04], ArrowDown: [0, 0.04] }[event.key] ?? [];
    if (dx === undefined || dy === undefined || event.metaKey || event.altKey || event.ctrlKey) return;
    event.preventDefault();
    const { x, v, bright } = places[at]!;
    onLook(swap(look, at, spot(side, (x + dx + 1) % 1, between(v + dy), bright)));
  };
  return (
    <div
      role="group"
      tabIndex={0}
      aria-label="Any colour: hue across, fuller downwards"
      className="relative h-76 shrink-0 cursor-crosshair touch-none rounded-surface outline-none select-none focus-visible:focus-ring"
      onPointerDown={(event) => event.button === 0 && (event.currentTarget.setPointerCapture(event.pointerId), move(event, true))}
      onPointerMove={(event) => event.buttons === 1 && (setHeld(true), move(event))}
      onPointerUp={() => setHeld(false)}
      onPointerCancel={() => setHeld(false)}
      onKeyDown={step}
    >
      <Ground side="light" shown={side === "light"} />
      <Ground side="dark" shown={side === "dark"} />
      <span aria-hidden className="look-field-dots absolute inset-0 rounded-surface" />
      {places.map(({ x, v }, i) => (
        <span key={i} aria-hidden data-x={x} data-y={v} data-held={(held && i === at) || undefined} className={cx("look-pin pointer-events-none absolute", i === at && "z-1")}>
          <span data-paint={paint(colours[i]!)} className={cx("look-pin-head absolute -translate-1/2 rounded-full", i === at ? "size-9 border-3" : "size-6 border-2")} />
        </span>
      ))}
    </div>
  );
}

/** One colour of the look, by its code; in it, that's the one in hand. A code that isn't one changes nothing, and goes as it's left. */
function Code({ look, i, at, onAt, onLook }: Inner & { i: number }) {
  const [typed, setTyped] = useState<string | null>(null);
  const colour = look.colours[i]!;
  const several = look.colours.length > 1;
  const wrong = typed !== null && (typed.length > 6 || /[^#0-9A-F]/.test(typed)) && !parse(typed);
  return (
    <span className={cx("flex h-control-sm items-center gap-1.5 rounded-control ps-1.5 text-label tabular-nums focus-within:focus-ring", several ? "pe-0.5" : "pe-1.5", !several || i === at ? "bg-fill-subtle" : "text-muted-foreground hover:bg-fill-subtle")}>
      <label className="flex cursor-text items-center gap-1.5">
        <span aria-hidden data-paint={paint(colour)} className="look-dot size-4 shrink-0 rounded-full" />
        <input
          aria-label={several ? `Colour ${i + 1}` : "Colour code"}
          aria-invalid={wrong || undefined}
          title={wrong ? "Six letters or numbers, 0 to 9 and A to F" : undefined}
          value={typed ?? paint(colour)}
          maxLength={7}
          spellCheck={false}
          className="w-15 bg-transparent outline-none aria-invalid:text-destructive"
          onFocus={(event) => (event.currentTarget.select(), onAt(i))}
          onChange={(event) => {
            const text = event.currentTarget.value.toUpperCase();
            setTyped(text);
            const own = parse(text);
            if (!own) return;
            const next = settle(own);
            onLook(swap(turn(look, sideOf(next)), i, next));
          }}
          onBlur={() => setTyped(null)}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key !== "Escape" || typed === null) return;
            event.stopPropagation();
            setTyped(null);
          }}
        />
      </label>
      {several && (
        <TooltipIconButton tooltip="Remove colour" size="icon-xs" onClick={() => (onAt(0), onLook({ ...look, named: null, colours: look.colours.toSpliced(i, 1) }))}>
          <X />
        </TooltipIconButton>
      )}
    </span>
  );
}

/** One way to take it further, on a rail that shows what its ends look like. */
const Dial = ({ label, value, low, mid, high, grain, onChange }: { label: string; value: number; low?: string; mid?: string; high: string; grain?: boolean; onChange: (value: number) => void }) => (
  <label className="flex h-9 items-center gap-3 text-label">
    <span className="w-19 shrink-0">{label}</span>
    <input type="range" min={0} max={100} value={Math.round(value)} aria-label={label} data-low={low} data-mid={mid} data-high={high} data-rail={grain ? "grain" : undefined} className="look-dial min-w-0 flex-1" onChange={(event) => onChange(Number(event.currentTarget.value))} />
  </label>
);

const SIDES = ([["light", "Light", Sun], ["dark", "Dark", Moon]] as const).map(([value, label, Glyph]) => ({
  value,
  label: (
    <span className="flex items-center gap-1.5 px-0.5">
      <Glyph className="size-icon-sm" />
      {label}
    </span>
  ),
}));

export function Studio({ look, onLook }: { look: Look; onLook: OnLook }) {
  const { side, colours, named, from, grain, page, shell } = look;
  const [held, onAt] = useState(0);
  const at = Math.min(held, colours.length - 1);
  const own = touched(look);
  const now = colours[at]!;
  const { x, v, bright } = placeOf(side, now);
  const shade = (to: number) => paint(spot(side, x, v, to));
  const ground = (to: number) => hex(shellAt(side, drawnAs(now), to));
  const blend = () => {
    // A neighbour of the last: a third of the way round is a clash, a seventh is a sky.
    const last = placeOf(side, colours.at(-1)!);
    onAt(colours.length);
    onLook({ ...look, named: null, colours: [...colours, spot(side, (last.x + 0.14) % 1, Math.max(0.45, last.v), last.bright)] });
  };
  // The window wears a blend at one lightness (look.ts's wear), so Brightness is the whole blend's.
  const brighten = (to: number) => onLook({ ...look, named: null, colours: colours.map((each) => (({ x, v }) => spot(side, x, v, to))(placeOf(side, each))) });
  return (
    <section aria-label="Colour" data-field="theme" className="flex flex-col">
      <div className="flex h-14 items-center">
        <h2 className="text-sm font-medium">Colour</h2>
        <Segmented label="Light or dark" fill className="ms-auto w-auto! app-no-drag" value={side} options={SIDES} onChange={(to) => onLook(turn(look, to))} />
      </div>
      <div role="radiogroup" aria-label="Ready colours" className="mt-1 grid grid-cols-4 gap-2">
        {NAMED[side].map(({ name, at: colour }, i) => (
          <button key={i} type="button" role="radio" aria-checked={i === named} data-side={side} data-from={(named === null && i === from) || undefined} data-paint={paint(colour)} onClick={() => (onAt(0), onLook({ ...look, colours: [colour], named: i, from: i }))} className="look-chip flex h-21.5 cursor-pointer items-end rounded-surface px-2.5 pb-1.5 text-start text-xs font-medium">
            {name}
          </button>
        ))}
      </div>
      <Failed field="theme" className="mt-2" />
      <div className="mt-5 mb-1 flex h-control-sm items-center">
        <h3 className="flex-1 text-xs font-medium text-muted-foreground">Make it yours</h3>
        <Button variant="ghost" size="sm" className="-me-2 text-label font-normal!" disabled={!own} onClick={() => (onAt(0), onLook(fresh(side, from)))}>
          {own && <span aria-hidden data-paint={paint(NAMED[side][from]!.at)} className="look-dot size-3.5 rounded-full" />}
          {own ? `Reset to ${NAMED[side][from]!.name}` : "Reset"}
        </Button>
      </div>
      <Field look={look} at={at} onAt={onAt} onLook={onLook} />
      <div className="mt-3 flex flex-wrap items-center gap-1">
        {colours.map((_, i) => (
          <Code key={i} look={look} i={i} at={at} onAt={onAt} onLook={onLook} />
        ))}
        {colours.length < 3 && (
          <button type="button" onClick={blend} className="flex h-control-sm cursor-pointer items-center gap-1.5 rounded-control px-2 text-label whitespace-nowrap text-muted-foreground hover:bg-fill-subtle hover:text-foreground focus-visible:focus-ring">
            <Plus className="size-icon-sm" />
            Blend{colours.length === 1 && " another colour"}
          </button>
        )}
      </div>
      <div className="mt-3 flex flex-col">
        <Dial label="Brightness" value={bright} low={shade(0)} mid={shade(50)} high={shade(100)} onChange={brighten} />
        <Dial label="Sidebar tint" value={shell} low={ground(0)} mid={ground(50)} high={ground(100)} onChange={(to) => onLook({ ...look, shell: to })} />
        <Dial label="Page tint" value={page} low={hex({ l: side === "light" ? 1 : 0.21, c: 0, h: 0 })} high={paint(now)} onChange={(to) => onLook({ ...look, page: to })} />
        <Dial label="Grain" value={grain} high={paint(now)} grain onChange={(to) => onLook({ ...look, grain: to })} />
      </div>
    </section>
  );
}
