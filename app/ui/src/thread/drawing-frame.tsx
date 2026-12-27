// A drawing's page, in a frame of its own origin: what it says is checked (shared/draw.ts), and only from its own window.
import { type ReactNode, type RefObject, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { DRAW_WORDS as D, type DrawTheme, fromPage, type FromPage, type ToPage } from "../../../shared/draw";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { X } from "../icons";
import { KeptHold } from "./kept";

/** How long a page has to say it started; one with its own protocol may load its parts from the web first. */
const START_MS = 10_000;
const SPOKEN_START_MS = 30_000;

const SIZES = "drawing-sizes";
const STATES = "drawing-states";
function load<T>(at: string): Map<string, T> {
  try {
    return new Map(Object.entries(JSON.parse(localStorage.getItem(at) ?? "{}")));
  } catch {
    return new Map();
  }
}
/** What a page filled in, and its height, by drawing: both come back when its frame does, also after a restart. */
const states = load<string>(STATES);
const sizes = load<{ px: number }>(SIZES);
function keep<T>(map: Map<string, T>, at: string, key: string, value: T, max = 200) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value!);
  for (;;) {
    try {
      return localStorage.setItem(at, JSON.stringify(Object.fromEntries(map)));
    } catch {
      if (map.size <= 1) return;
      map.delete(map.keys().next().value!);
    }
  }
}

/** As high as most drawings are, and as one still being written is at the least. */
const USUAL = 240;

/** Where a drawing will be, from its first moment on: quiet, as high as most are. */
export const Room = ({ words = D.making, fill }: { words?: string; fill?: boolean }) => (
  <div role="status" className={cx("grid place-items-center rounded-row bg-fill-subtle text-sm text-muted-foreground", fill ? "h-full" : "h-60")}><span className="shimmer">{words}</span></div>
);

/** Whether something of the app is open over the page (the picture viewer, ⌘K). */
const cover = () => document.querySelector<HTMLElement>("[data-base-ui-portal] :is([role=dialog], [role=alertdialog])");

/** `large`, but for while something else is open: that would lie under the large view, which is over all the page. */
function useOver(large: boolean): boolean {
  const [under, setUnder] = useState(false);
  useEffect(() => {
    if (!large) return;
    const look = () => setUnder(cover() !== null);
    const watch = new MutationObserver(look);
    watch.observe(document.body, { childList: true });
    return () => {
      watch.disconnect();
      setUnder(false);
    };
  }, [large]);
  return large && !under;
}

/** The app's tokens as they stand, by their own names. */
export function themeNow(): DrawTheme {
  const root = document.documentElement;
  const vars: Record<string, string> = {};
  for (const [name, [value]] of root.computedStyleMap()) if (name.startsWith("--") && !name.startsWith("--tw-")) vars[name] = String(value).trim();
  return { scheme: getComputedStyle(root).colorScheme === "light" ? "light" : "dark", vars };
}

/** The last press, as main counts them; none once the browser counts it no more, for one main can't hear (a touch). */
let last: { count: number; used: boolean } | undefined;
/** The press the user just made in `frame`, for `use`, also some time later. */
export async function pressIn(frame: HTMLIFrameElement | null) {
  if (!frame || document.activeElement !== frame || !navigator.userActivation.isActive) return undefined;
  const count = (await window.brigadier?.presses?.()) ?? 0;
  if (last?.count === count) return last;
  const press = (last = { count, used: false });
  const timer = setInterval(() => {
    if (navigator.userActivation.isActive) return;
    clearInterval(timer);
    if (last === press) last = undefined;
  }, 100);
  return press;
}
/** Whether there is a press to use, true once for each. */
export function use(press: Awaited<ReturnType<typeof pressIn>>): boolean {
  if (!press || press.used) return false;
  return (press.used = true);
}
/** Whether the user just pressed something in `frame`, true once a press. */
export const pressedIn = async (frame: HTMLIFrameElement | null) => use(await pressIn(frame));

export const tell = (frame: HTMLIFrameElement | null, message: ToPage) => frame?.contentWindow?.postMessage({ brigadier: 1, ...message }, "*");

/**
 * `keptBy`: whose filled-in state and size it is, one for all of a drawing's revisions. `onSilent`: it never started.
 * `large`: over the whole window, with `foot` under it; the same frame where it is, so all in it stays.
 * `live`: a page still being written, or that was as this began: `written` is all of it so far, drawn as it grows.
 * `speak`: a page with its own protocol (thread/app-page.ts), which hears it and is told the theme; `opening`: said till it starts.
 */
export function DrawingFrame({ ref, src, title, keptBy, locked, large, foot, live, written, speak, opening, onClose, onSaid, onSilent }: {
  ref: RefObject<HTMLIFrameElement | null>;
  src: string;
  title: string;
  keptBy: string;
  locked: boolean;
  large: boolean;
  foot: ReactNode;
  live?: "writing" | "done" | null;
  written?: string;
  speak?: { hear: (data: unknown) => FromPage | null; theme: (theme: DrawTheme) => void };
  opening?: string;
  onClose: () => void;
  onSaid: (said: FromPage) => void;
  onSilent: () => void;
}) {
  const [height, setHeight] = useState(() => sizes.get(keptBy)?.px);
  const [largeHeight, setLargeHeight] = useState<number>();
  /** The highest it was while it's written: it only grows till then. */
  const [most, setMost] = useState(USUAL);
  const [measured, setMeasured] = useState(false);
  /** How often it said it started. */
  const [ready, setReady] = useState(0);
  const over = useOver(large);
  const sheet = useRef<HTMLDialogElement>(null);
  // The page reads its state from its window's name as it starts, and keeps it there itself over a reload.
  const [name] = useState(() => states.get(keptBy) ?? "");
  const hold = useContext(KeptHold);
  const hear = useEffectEvent((said: FromPage) => {
    // One still written shows once there is something to see.
    if (said.type === "height" && !said.px && live === "writing") return;
    if (said.type === "height") {
      if (over) setLargeHeight(said.px);
      else {
        // Grown by what the user does in it: it stays under their pointer, as a row they open does.
        if (said.px !== height && document.activeElement === ref.current) hold();
        keep(sizes, SIZES, keptBy, { px: said.px });
        setHeight(said.px);
        setMost(Math.max(most, said.px));
      }
      setMeasured(true);
      onSaid(said);
    } else if (said.type === "state") keep(states, STATES, keptBy, said.state, 50);
    // The thread hears it as over any other row: it scrolls by itself, but its listeners don't hear a frame's wheel.
    else if (said.type === "wheel") over || ref.current?.dispatchEvent(new WheelEvent("wheel", { deltaX: said.x, deltaY: said.y, bubbles: true }));
    else if (said.type === "escape") over && onClose();
    else {
      if (said.type === "ready" && speak) {
        setMeasured(true);
        setHeight((now) => now ?? USUAL);
      } else if (said.type === "ready") {
        tell(ref.current, { type: "init", state: states.get(keptBy) ?? null, theme: themeNow(), pictures: true });
        if (over) tell(ref.current, { type: "full", on: true });
        if (locked) tell(ref.current, { type: "lock" });
        setReady(ready + 1);
      }
      onSaid(said);
    }
  });
  /** The last of `written`: its row lets it go some time after it's done. */
  const source = useRef("");
  useEffect(() => {
    if (written !== undefined) source.current = written;
    if (ready && live) tell(ref.current, { type: "draw", html: source.current, done: live === "done" });
  }, [ref, ready, live, written]);
  const silent = useEffectEvent(onSilent);
  const read = useEffectEvent((data: unknown) => (speak ? speak.hear(data) : fromPage(data)));
  const themeTo = useEffectEvent((theme: DrawTheme) => (speak ? speak.theme(theme) : tell(ref.current, { type: "theme", theme })));
  const startMs = speak ? SPOKEN_START_MS : START_MS;
  useEffect(() => {
    const timer = setTimeout(() => silent(), startMs);
    const onMessage = (event: MessageEvent) => {
      if (!ref.current || event.source !== ref.current.contentWindow) return;
      const said = read(event.data);
      if (!said) return;
      if (said.type === "ready") clearTimeout(timer);
      hear(said);
    };
    // Most changes on the root (the window losing focus) change no token.
    let was = JSON.stringify(themeNow());
    const themed = () => {
      const theme = themeNow();
      const now = JSON.stringify(theme);
      if (now === was) return;
      was = now;
      themeTo(theme);
    };
    const watch = new MutationObserver(themed);
    watch.observe(document.documentElement, { attributes: true });
    const system = matchMedia("(prefers-color-scheme: dark)");
    addEventListener("message", onMessage);
    system.addEventListener("change", themed);
    return () => {
      clearTimeout(timer);
      watch.disconnect();
      removeEventListener("message", onMessage);
      system.removeEventListener("change", themed);
    };
  }, [ref, startMs]);
  const spoken = speak !== undefined;
  useLayoutEffect(() => {
    const dialog = sheet.current;
    if (!over || !dialog) {
      // What opened over it could not take the focus while this was up.
      const on = large ? cover() : null;
      if (on && !on.contains(document.activeElement)) (on.querySelector("input") ?? on).focus();
      return;
    }
    dialog.showModal();
    ref.current?.focus();
    const page = ref.current;
    if (!spoken) tell(page, { type: "full", on: true });
    return () => {
      if (!spoken) tell(page, { type: "full", on: false });
      dialog.close();
      setLargeHeight(undefined);
    };
  }, [over, large, ref, spoken]);
  const high = live === "writing" ? most : (height ?? USUAL);
  return (
    <div className="relative">
      {(height === undefined || ((speak || live) && !measured)) && <div className="absolute inset-0"><Room words={opening} fill /></div>}
      {/* Its place in the thread, held while it's away. */}
      {over && <svg aria-hidden width="100%" height={high} className="block" />}
      <dialog
        ref={sheet}
        role={over ? "dialog" : "presentation"}
        aria-label={over ? title : undefined}
        onCancel={(event) => {
          event.preventDefault();
          onClose();
        }}
        onKeyDown={(event) => event.stopPropagation()}
        onClick={(event) => event.target === event.currentTarget && onClose()}
        className={over ? "fixed inset-0 m-0 flex size-full max-h-none max-w-none items-center justify-center bg-dialog-backdrop p-10 text-foreground backdrop-blur-popover transition-opacity duration-popup-fast backdrop:bg-transparent starting:opacity-0" : "contents"}
      >
        <div className={over ? cx("flex max-h-full w-full max-w-287 flex-col bg-popover shadow-material dialog-card", speak && "h-full") : "contents"}>
          {over && (
            <div className="flex items-center gap-4 py-3 ps-6 pe-3">
              <h3 className="min-w-0 flex-1 truncate text-base font-medium">{title}</h3>
              <TooltipIconButton tooltip={D.close} tip={false} onClick={onClose}><X /></TooltipIconButton>
            </div>
          )}
          <div className={over ? cx("min-h-0 overflow-y-auto overscroll-contain px-6 pb-6", speak && "flex-1") : "contents"}>
            {/* Never 0 high: the browser stops drawing such a frame, and it could not say its height. Unseen till it has. */}
            <iframe
              ref={ref}
              src={src}
              name={name}
              title={title}
              height={Math.max((over ? largeHeight : undefined) ?? high, 1)}
              sandbox="allow-scripts allow-forms"
              className={cx("block w-full duration-popup-fast", live && !over ? "transition-all motion-reduce:transition-none" : "transition-opacity", over && speak && "h-full", !measured && "opacity-0")}
            />
          </div>
          {over && foot && <div className="flex flex-col gap-3 px-6 pb-5">{foot}</div>}
        </div>
      </dialog>
    </div>
  );
}
