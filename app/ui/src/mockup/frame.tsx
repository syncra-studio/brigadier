// A design on its own: its live page, or its picture where there is no page to run.
import { type ReactNode, type Ref, useContext, useEffect, useEffectEvent, useImperativeHandle, useRef, useState } from "react";

import { designUrl, type PageMessage } from "../../../shared/design";
import type { BoardDesign, BoardScreen } from "../../../shared/mockup";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { daemonRun } from "../session/composer";
import { KeptHold } from "../thread/kept";
import { connect, heightOf, pressed, stateOf } from "./bridge";

type LiveDesignProps = {
  session: string;
  /** `designKey`: what's kept of it. */
  id: string;
  design: BoardDesign;
  screen: BoardScreen;
  /** The Mac it's on is away: its picture. */
  offline?: boolean;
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
function DesignPage({ session, id, design: { name, frame, url, shot, h }, screen, offline = false, onMessage, ref, children, onAgain }: LiveDesignProps & { onAgain: () => void }) {
  const address = designUrl(url, name);
  const [ready, setReady] = useState(false);
  const [broken, setBroken] = useState(false);
  // One that threw as it started says it's ready all the same, with nothing in it.
  const threw = useRef(false);
  const [height, setHeight] = useState(() => heightOf(address));
  // Read once: a frame's name set again would be what the page started from no more.
  const [state] = useState(() => stateOf(id));
  const own = useRef(state);
  const hold = useContext(KeptHold);
  const el = useRef<HTMLIFrameElement>(null);
  useImperativeHandle(ref, () => el.current!, [offline]);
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
  // Used in its other place since (the chat's card, side by side): it starts again from there as it comes in view.
  const seen = useEffectEvent((entries: IntersectionObserverEntry[]) => entries.at(-1)!.isIntersecting && stateOf(id) !== own.current && onAgain());
  const hear = useEffectEvent((message: PageMessage) => {
    if (threw.current) return;
    if (message.type === "ready") {
      if (el.current?.closest(".board-stage")) el.current.contentWindow?.postMessage({ mockup: 1, type: "canvas" }, "*");
      setReady(true);
      setBroken(false);
    }
    if (message.type === "state") own.current = message.state;
    if (message.type === "error" && !ready) {
      threw.current = true;
      fail(message.message);
    }
    if (message.type === "ready" || message.type === "size") {
      // Grown by a click in it: the thread stays where it is.
      if (message.h !== height && document.activeElement === el.current) hold();
      setHeight(message.h);
    }
    // The browser scrolls the thread itself; this tells the thread it was the user.
    if (message.type === "wheel") el.current?.dispatchEvent(new WheelEvent("wheel", { ...spotOf(el.current, message), deltaX: message.dx, deltaY: message.dy, ctrlKey: message.ctrl, metaKey: message.meta, bubbles: true }));
    if (message.type === "link") return void pressed().then((real) => real && onMessage?.(message));
    onMessage?.(message);
  });
  useEffect(() => {
    if (offline || !el.current) return;
    const stop = connect(id, address, el.current, (message) => hear(message));
    const late = setTimeout(() => fail("The page never started."), START_MS);
    const view = new IntersectionObserver((entries) => seen(entries));
    view.observe(el.current);
    return () => (clearTimeout(late), view.disconnect(), stop());
  }, [id, address, offline]);

  return (
    <div className="design-box relative" data-width={phone ? 393 : 1440} data-height={measured ?? (h || viewport)}>
      {(!ready || offline) && shot && <img src={shot} alt={name} className={cx("absolute inset-0 size-full object-contain object-top", !phone && "rounded-surface")} />}
      {!offline && (
        <div className="absolute inset-0 overflow-clip">
          <iframe ref={el} data-start={ready && measured ? undefined : viewport} name={state} src={address} title={name} sandbox="allow-scripts allow-forms" className={cx("design-page relative block size-full", !phone && "rounded-surface", !ready && "opacity-0")} />
        </div>
      )}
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
