// A design on its own: its live page, or its picture where there is no page to run.
import { type ReactNode, type Ref, useContext, useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";

import { designUrl, type PageMessage } from "../../../shared/design";
import type { BoardDesign, BoardScreen } from "../../../shared/mockup";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { daemonRun } from "../session/composer";
import { KeptHold } from "../thread/kept";
import { heightOf, endPage, openPage, type Page, pausePage, post, pressed, settle } from "./bridge";

type LiveDesignProps = {
  session: string;
  /** `designKey`: what's kept of it. */
  id: string;
  design: BoardDesign;
  screen: BoardScreen;
  /** The Mac it's on is away: its picture. */
  offline?: boolean;
  /** It fills the Mockups tab, whatever height its page says. */
  playing?: boolean;
  /** Played and commented on: as tall as it is, scrolled by the tab with its comments. */
  commented?: boolean;
  /** What its page says, once the frame has done its own part. */
  onMessage?: (message: PageMessage) => void;
  /** Its live frame, for `under`. */
  ref?: Ref<HTMLIFrameElement | null>;
  /** Drawn over the page, in its box. */
  children?: ReactNode;
};

/** A design, live at its own width and as tall as its page says; its picture till then, and when it won't start. */
export function LiveDesign(props: LiveDesignProps) {
  const [tries, setTries] = useState(0);
  return <DesignPage key={`${props.design.url}:${tries}`} {...props} onAgain={() => setTries(tries + 1)} />;
}

/** A spot of the page, on the screen: side by side it's drawn smaller. */
function spotOf(el: HTMLIFrameElement, { x, y }: { x: number; y: number }) {
  const { left, top, width } = el.getBoundingClientRect();
  const zoom = width / el.offsetWidth;
  return { clientX: left + x * zoom, clientY: top + y * zoom };
}

/** How long a page has to say it's ready. */
const START_MS = 10_000;
function DesignPage({ session, id, design: { name, frame, url, shot, h }, screen, offline = false, playing = false, commented = false, onMessage, ref, children, onAgain }: LiveDesignProps & { onAgain: () => void }) {
  const address = designUrl(url, name);
  const [ready, setReady] = useState(false);
  const [broken, setBroken] = useState(false);
  const [height, setHeight] = useState(() => heightOf(address));
  const hold = useContext(KeptHold);
  const box = useRef<HTMLDivElement>(null);
  const page = useRef<Page>(null);
  /** How far down the user is in it, played. */
  const down = useRef(0);
  const phone = screen === "phone";
  // A frame opened in a hidden pane can report zero, clamped to one by pageMessage.
  const measured = height && height > 1 ? height : undefined;
  const viewport = phone ? 852 : 900;

  const fail = useEffectEvent((error: string) => {
    if (broken || ready) return;
    setBroken(true);
    // Rust tells its agent, once for a page.
    void daemonRun(["mockup", session, "failed", JSON.stringify({ frame, url, error })]);
  });
  const hear = useEffectEvent((message: PageMessage) => {
    const { el } = page.current!;
    if (message.type === "ready") {
      setReady(true);
      setBroken(false);
    }
    if (message.type === "error") fail(message.message);
    if (message.type === "scroll") return void (playing && (down.current = message.y));
    if (!playing && (message.type === "ready" || message.type === "size")) {
      const now = heightOf(address);
      // Grown by a click in it: the thread stays where it is.
      if (now !== height && document.activeElement === el) hold();
      setHeight(now);
    }
    // The browser scrolls the thread itself; this tells the thread it was the user.
    if (message.type === "wheel") el.dispatchEvent(new WheelEvent("wheel", { ...spotOf(el, message), deltaX: message.dx, deltaY: message.dy, ctrlKey: message.ctrl, metaKey: message.meta, bubbles: true }));
    if (message.type === "link") return void pressed().then((real) => real && onMessage?.(message));
    onMessage?.(message);
  });
  // Made outside React, so its state is its name before it loads.
  useLayoutEffect(() => {
    if (offline) return;
    const here = (page.current = openPage(id, address, box.current!, (message) => hear(message)));
    setReady(false);
    const late = setTimeout(() => fail("The page never started."), START_MS);
    const view = new IntersectionObserver((entries) => pausePage(here, !entries.at(-1)!.isIntersecting));
    view.observe(here.el);
    return () => (clearTimeout(late), view.disconnect(), (page.current = null), endPage(here));
  }, [id, address, offline]);
  // Played, its keys are its own.
  useEffect(() => {
    if (ready && page.current) post(page.current.el, { type: "canvas", on: !playing });
  }, [ready, playing, id, address, offline]);
  // Commented on, the tab scrolls it instead of its page: it stays as far down, there and back.
  useLayoutEffect(() => {
    const place = commented && box.current!.closest(".design-place");
    if (!place) return;
    // Its height as played, at once: the one it has on the canvas may be too short to be this far down.
    const said = page.current?.said;
    if (said && said !== height) return setHeight(said);
    place.scrollTop = down.current;
    return () => void (down.current = place.scrollTop);
  }, [commented, height]);
  useEffect(() => {
    if (playing) {
      if (down.current && page.current) post(page.current.el, { type: "scroll", y: down.current });
    } else if (!commented) down.current = 0;
  }, [playing, commented]);
  // Its page has its own size again: time for it to say so.
  useEffect(() => {
    if (playing) return;
    const late = setTimeout(() => page.current && setHeight(settle(page.current)), 300);
    return () => clearTimeout(late);
  }, [playing]);
  useLayoutEffect(() => {
    if (!page.current) return;
    const { el, ready } = page.current;
    el.title = name;
    el.className = cx("design-page relative block size-full", !phone && "rounded-surface", !ready && "opacity-0");
    if (ready && measured) delete el.dataset.start;
    else el.dataset.start = String(viewport);
  });
  // Once the page is there: its caller may set `inert` on it.
  useImperativeHandle(ref, () => page.current?.el!, [id, address, offline]);

  return (
    <div className="design-box relative" data-width={phone ? 393 : 1440} data-height={measured ?? (h || viewport)}>
      {(!ready || offline) && shot && <img src={shot} alt={name} className={cx("absolute inset-0 size-full object-contain object-top", !phone && "rounded-surface")} />}
      <div ref={box} className="absolute inset-0 overflow-clip" />
      {children}
      {broken && !offline && (
        <p role="status" className="absolute inset-x-0 bottom-4 z-20 mx-auto flex h-8.5 w-max items-center gap-2 rounded-capsule border border-border bg-card px-3.5 text-label text-muted-foreground shadow-raised">
          This design didn’t open
          <Button variant="link-blue" size="inline" onClick={onAgain}>Try again</Button>
        </p>
      )}
    </div>
  );
}
