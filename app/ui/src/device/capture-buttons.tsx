import { useEffect, useId, useState, type ReactNode } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Camera } from "../icons/browser";
import { RecordCircle, Stop } from "../icons/thread";
import { DEVICE_WORDS as W } from "../../../shared/device";

/*
 * The device bar's Screenshot and Record, as the system's device window has them (studied frame by frame, Dec 2026):
 * its SF Symbols at its sizes, a native tooltip with no keys in it, and no feedback on a screenshot but the saved card.
 * Recording, Record blurs into a running m:ss timer and a red Stop beside it while the slot widens, 280 ms in and
 * 230 ms back; nothing pulses.
 */

type Drawn = { url: string; width: number; height: number };
const symbols = new Map<string, Promise<Drawn | null>>();

/** An SF Symbol from main, in the text's colour at the system's size times `scale`; `fallback` off macOS. */
function SfSymbol({ name, scale = 1, fallback }: { name: string; scale?: number; fallback: ReactNode }) {
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const id = useId();
  useEffect(() => {
    if (!window.brigadier?.symbol) return;
    if (!symbols.has(name)) symbols.set(name, window.brigadier.symbol(name).catch(() => null));
    let live = true;
    void symbols.get(name)!.then((next) => live && setDrawn(next));
    return () => void (live = false);
  }, [name]);
  if (!drawn) return fallback;
  // Main's picture is 4 px a point; the symbol's own box keeps its baseline padding, as AppKit draws it.
  const { url, width, height } = drawn;
  return (
    <svg width={(width / 4) * scale} height={(height / 4) * scale} viewBox={`0 0 ${width} ${height}`} aria-hidden className="size-auto shrink-0">
      <mask id={id} className="mask-type-alpha">
        <image href={url} width={width} height={height} />
      </mask>
      <rect width={width} height={height} fill="currentColor" mask={`url(#${id})`} />
    </svg>
  );
}

/** A recording's running time, "0:03", from when Rust started it; an hour on, "1:00:03". */
function Timer({ since, active }: { since: number; active: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    // On each whole second of the recording, so the digits turn as the system's do.
    let timer = 0;
    const tick = () => {
      setNow(Date.now());
      timer = window.setTimeout(tick, 1000 - ((Date.now() - since) % 1000));
    };
    tick();
    return () => clearTimeout(timer);
  }, [since, active]);
  const all = Math.max(0, Math.floor((now - since) / 1000));
  const [h, m, s] = [Math.floor(all / 3600), Math.floor(all / 60) % 60, all % 60];
  const two = (n: number) => String(n).padStart(2, "0");
  return <span className="text-label text-foreground tabular-nums">{h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`}</span>;
}

const BUTTON = "rounded-capsule";

export function ScreenshotButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon-md" className={BUTTON} title={W.screenshot} aria-label={W.screenshot} onClick={onClick}>
      <SfSymbol name="camera.viewfinder" fallback={<Camera />} />
    </Button>
  );
}

/** Record, or while `recording` (its start, ms since 1970) the timer and Stop; the one press toggles it. */
export function RecordButton({ recording, onClick }: { recording: number | null; onClick: () => void }) {
  // The last start stays drawn while the timer blurs out.
  const [since, setSince] = useState(recording);
  useEffect(() => void (recording && setSince(recording)), [recording]);
  const on = recording !== null;
  const shown = recording ?? since;
  return (
    <span data-recording={on || undefined} className="capture-record">
      <Button variant="ghost" size="icon-md" className={cx(BUTTON, "capture-swap", on && "capture-gone")} title={W.record} aria-label={W.record} tabIndex={on ? -1 : undefined} onClick={onClick}>
        <SfSymbol name="record.circle" fallback={<RecordCircle />} />
      </Button>
      <span className={cx("capture-swap flex items-center gap-3 ps-1.5", !on && "capture-gone")}>
        {shown !== null && <Timer since={shown} active={on} />}
        <button type="button" className="flex size-control-sm shrink-0 items-center justify-center rounded-capsule bg-record-stop-fill text-record-stop" title={W.stopRecording} aria-label={W.stopRecording} tabIndex={on ? undefined : -1} onClick={onClick}>
          <SfSymbol name="stop.fill" scale={2 / 3} fallback={<Stop className="size-2" />} />
        </button>
      </span>
    </span>
  );
}
