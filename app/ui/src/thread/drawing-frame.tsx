// A drawing's page, in a frame of its own origin: what it says is checked (shared/draw.ts), and only from its own window.
import { type RefObject, useContext, useEffect, useEffectEvent, useState } from "react";

import { type DrawTheme, fromPage, type FromPage, type ToPage } from "../../../shared/draw";
import { KeptHold } from "./kept";

/** How long a page has to say it started. */
const START_MS = 10_000;

/** What a page filled in, by drawing, and its height and width, by revision: a frame that comes back starts from them. */
const states = new Map<string, string>();
const sizes = new Map<string, { px: number; wide: boolean }>();
function keep<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > 200) map.delete(map.keys().next().value!);
}

/** Whether a page last asked for the whole column. */
export const wideOf = (src: string) => sizes.get(src)?.wide ?? false;

/** The app's tokens as they stand, by their own names. */
function themeNow(): DrawTheme {
  const root = document.documentElement;
  const vars: Record<string, string> = {};
  for (const [name, [value]] of root.computedStyleMap()) if (name.startsWith("--") && !name.startsWith("--tw-")) vars[name] = String(value).trim();
  return { scheme: getComputedStyle(root).colorScheme === "light" ? "light" : "dark", vars };
}

/** The press last taken, as main counts them; none once the browser counts it no more, for one main can't hear (a touch). */
let taken: number | undefined;
/** Whether the user just pressed something in `frame`, true once a press. */
export async function pressedIn(frame: HTMLIFrameElement | null): Promise<boolean> {
  if (!frame || document.activeElement !== frame || !navigator.userActivation.isActive) return false;
  const press = (await window.brigadier?.presses?.()) ?? 0;
  if (taken === press) return false;
  taken = press;
  const timer = setInterval(() => {
    if (navigator.userActivation.isActive) return;
    clearInterval(timer);
    if (taken === press) taken = undefined;
  }, 100);
  return true;
}

export const tell = (frame: HTMLIFrameElement | null, message: ToPage) => frame?.contentWindow?.postMessage({ brigadier: 1, ...message }, "*");

/** `keptBy`: whose filled-in state it is, one for all of a drawing's revisions. `onSilent`: it never started. */
export function DrawingFrame({ ref, src, title, keptBy, locked, onSaid, onSilent }: {
  ref: RefObject<HTMLIFrameElement | null>;
  src: string;
  title: string;
  keptBy: string;
  locked: boolean;
  onSaid: (said: FromPage) => void;
  onSilent: () => void;
}) {
  const [height, setHeight] = useState(() => sizes.get(src)?.px);
  // The page reads its state from its window's name as it starts, and keeps it there itself over a reload.
  const [name] = useState(() => states.get(keptBy) ?? "");
  const hold = useContext(KeptHold);
  const hear = useEffectEvent((said: FromPage) => {
    if (said.type === "height") {
      // Grown by what the user does in it: it stays under their pointer, as a row they open does.
      if (said.px !== height && document.activeElement === ref.current) hold();
      keep(sizes, src, { px: said.px, wide: said.wide });
      setHeight(said.px);
      onSaid(said);
    } else if (said.type === "state") keep(states, keptBy, said.state);
    // The thread hears it as over any other row: it scrolls by itself, but its listeners don't hear a frame's wheel.
    else if (said.type === "wheel") ref.current?.dispatchEvent(new WheelEvent("wheel", { deltaX: said.x, deltaY: said.y, bubbles: true }));
    else {
      if (said.type === "ready") {
        tell(ref.current, { type: "init", state: states.get(keptBy) ?? null, theme: themeNow(), pictures: true });
        if (locked) tell(ref.current, { type: "lock" });
      }
      onSaid(said);
    }
  });
  const silent = useEffectEvent(onSilent);
  useEffect(() => {
    const timer = setTimeout(() => silent(), START_MS);
    const onMessage = (event: MessageEvent) => {
      if (!ref.current || event.source !== ref.current.contentWindow) return;
      const said = fromPage(event.data);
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
      tell(ref.current, { type: "theme", theme });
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
  }, [ref]);
  // Never 0 high: the browser stops drawing such a frame, and it could not say its height.
  return <iframe ref={ref} src={src} name={name} title={title} height={Math.max(height ?? 96, 1)} sandbox="allow-scripts allow-forms" className="block w-full" />;
}
