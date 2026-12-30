import { type Ref, type RefObject, useEffect, useEffectEvent, useImperativeHandle, useRef, useState } from "react";

import { ArrowUp, ArrowUpRight, PlayTriangle, Stop } from "../../icons";
import { keysOf, matches, pressOf } from "../../shortcuts";
import { Button } from "../button";
import { cx } from "../cx";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip";
import { COMPOSER_WORDS as W, QUEUE_WORDS, sendTo } from "../../../../shared/session/composer";

/** A second Esc within this long stops the run (the first one arms the button). */
const ESC_WINDOW_MS = 2000;
/** Menus, dialogs, the composer's own menus and the settings panel take their Esc first. */
const TAKES_ESC = ["[role=dialog]", "[role=menu]", "[role=listbox]", "[data-slot=composer-menu]", ".side-panel[data-open]"].join(", ");
const TEXT_FIELD = "input, textarea, select, [contenteditable=true], [contenteditable='']";

/**
 * An Esc on the approval card in the composer's place, told to the two-press stop: true when it was the second press,
 * so the card leaves it alone; else, with `arms`, it counts as the first.
 */
export type CardEsc = (arms: boolean) => boolean;

/**
 * The two-press stop: while the run can be stopped, the first Esc outside menus and dialogs leaves the field
 * (keeping its text) and arms Stop; a second within two seconds stops. With nothing to stop, Esc puts the
 * cursor in the field. A first Esc on an approval card (`cardEsc`) arms it too; if the turn ends before the second,
 * that one does nothing. Returns whether Stop is armed.
 */
function useEscToStop(stoppable: boolean, onStop: () => void, button: RefObject<HTMLElement | null>, cardEsc?: Ref<CardEsc>): boolean {
  const [armedAt, setArmedAt] = useState<number | null>(null);
  const [byCard, setByCard] = useState(false);
  useImperativeHandle(cardEsc, () => (arms) => {
    const now = performance.now(); // the clock of `event.timeStamp`
    if (armedAt !== null && now - armedAt < ESC_WINDOW_MS && (stoppable || byCard)) {
      setArmedAt(null);
      if (stoppable) onStop();
      return true;
    }
    if (arms && stoppable) {
      setArmedAt(now);
      setByCard(true);
    }
    return false;
  });
  const stopNow = useEffectEvent(onStop);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matches(event, "stop") || event.defaultPrevented || document.querySelector(TAKES_ESC)) return;
      const armed = armedAt !== null && event.timeStamp - armedAt < ESC_WINDOW_MS;
      // Armed by a card, the next card may still hide the button: the column it sits in is what has to show.
      const shown = armed && byCard ? button.current?.closest("[data-slot=composer]") : button.current;
      if (!button.current || !shown?.checkVisibility() || button.current.closest("[inert]")) return;
      // The Esc that denied, still held down, isn't a second press.
      if (armed && byCard && event.repeat) return;
      const host = button.current.closest("[data-minichat]");
      const inHost = (node: EventTarget | null) => node instanceof Element && node.closest("[data-minichat]") === host;
      // On the Mockups canvas, Esc outside the minichat clears the canvas pick instead of focusing or arming Stop;
      // once armed from inside this minichat, the second Esc stops even after the first blurred the field.
      if (host && !inHost(event.target) && !inHost(document.activeElement) && !(stoppable && armed)) return;
      const field = button.current?.closest("[data-slot=composer-card]")?.querySelector<HTMLElement>("[contenteditable]");
      const active = document.activeElement;
      if (!stoppable) {
        if (armed && byCard) return setArmedAt(null);
        // Over the canvas Esc only goes back: the field is its last step.
        if (host) field === active && field?.blur();
        else if (!(active instanceof HTMLElement && active.matches(TEXT_FIELD))) field?.focus();
        return;
      }
      if (field && active === field) field.blur();
      if (armed) {
        if (host) event.stopPropagation();
        setArmedAt(null);
        stopNow();
      } else {
        setArmedAt(event.timeStamp);
        setByCard(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [stoppable, armedAt, byCard, button]);
  useEffect(() => {
    if (armedAt === null) return;
    const timer = setTimeout(() => setArmedAt(null), ESC_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [armedAt]);
  return armedAt !== null && stoppable;
}

const MAC = navigator.userAgent.includes("Mac");

/** Whether the gesture that starts a new session is held now, while `on`: ⌘ (Ctrl elsewhere) with ⌥, as the
 * keys take it, or over `button`, as a click does. ⌘ alone and Enter is a follow-up, so ↗ mustn't show for it. */
function useModHeld(on: boolean, button: RefObject<HTMLButtonElement | null>): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!on) return;
    const check = (event: KeyboardEvent | PointerEvent) => setHeld((MAC ? event.metaKey : event.ctrlKey) && (event.altKey || !!button.current?.matches(":hover")));
    const off = () => setHeld(false);
    window.addEventListener("keydown", check);
    window.addEventListener("keyup", check);
    // A ⌘ let go where no key-up reached us shows up as soon as the pointer moves.
    window.addEventListener("pointermove", check);
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("keydown", check);
      window.removeEventListener("keyup", check);
      window.removeEventListener("pointermove", check);
      window.removeEventListener("blur", off);
      setHeld(false);
    };
  }, [on, button]);
  return on && held;
}

/**
 * The composer's send button, a circle: ↑ sends (queues or steers while a turn runs), ■ stops (also while
 * Esc is armed), ▶ resumes a stopped run. With `onSendNew`, holding ⌘⌥, or ⌘ over it, turns ↑ into ↗ and a click starts the message
 * as a new session [D183, D204]. Disabled with nothing to send, or with `blocked` saying why.
 */
export function SendButton({
  empty,
  running,
  canStop,
  canResume = false,
  blocked,
  shell = false,
  to,
  onSend,
  onSendNew,
  onStop,
  onResume,
  queueKey,
  cardEsc,
}: {
  empty: boolean;
  running: boolean;
  canStop: boolean;
  canResume?: boolean;
  /** Why it can't send now ("Reconnecting…"): disabled, with this as its tip. */
  blocked?: string;
  /** What's typed is a shell command, or will be: Run. */
  shell?: boolean;
  /** The worker the message goes to alone (the composer's To:). */
  to?: string;
  onSend: () => void;
  /** Starts the message as a new session (⌘-click); without it ⌘ changes nothing. */
  onSendNew?: () => void;
  onStop: () => void;
  onResume?: () => void;
  /** The agent's own key that queues, while a send goes into the running work instead. */
  queueKey?: string | null;
  /** Takes the Esc presses of the approval card in the composer's place. */
  cardEsc?: Ref<CardEsc>;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const armed = useEscToStop(canStop, onStop, button, cardEsc);
  const state = armed || (canStop && empty && !shell) ? "stop" : !running && empty && canResume && !shell ? "resume" : "send";
  const modHeld = useModHeld(onSendNew !== undefined, button);
  const run = state === "send" && shell;
  const asNew = state === "send" && !shell && onSendNew !== undefined && modHeld && !empty;
  const steers = running && !empty && queueKey;
  const verb = steers ? QUEUE_WORDS.steer : running && !empty ? W.queue : onSendNew ? "Send" : W.send;
  const queues = steers ? ` · ${W.queue} ${queueKey.split(" ").map(pressOf).join(" ")}` : "";
  const tip =
    state === "stop"
      ? armed
        ? "Press Esc again to stop"
        : W.stop
      : state === "resume"
        ? W.resume
        : (blocked ?? (run ? (running ? W.runAfter : W.runNow) : to !== undefined ? sendTo(to) : asNew ? "Start as a new chat" : onSendNew ? `${verb} ${keysOf("send")[0]}${queues} · Start as a new chat ${keysOf("start-new")[0]}` : verb + queues));
  // A circle, as the old app's: not the icon-button corner (D27-D29 are about ghost icons).
  return (
    <Tooltip>
      <TooltipTrigger
        delay={0}
        render={
          <Button
            ref={button}
            aria-label={tip}
            size={null}
            data-state={state}
            // Resume waits while one is on its way (no `onResume`) or offline, as Send does.
            disabled={state === "send" ? empty || blocked !== undefined : state === "resume" && (blocked !== undefined || !onResume)}
            onClick={(event) => (state === "stop" ? onStop() : state === "resume" ? onResume?.() : onSendNew && !shell && (asNew || (MAC ? event.metaKey : event.ctrlKey)) ? onSendNew() : onSend())}
            className={cx("inline-flex rounded-capsule transition-all motion-safe:active:scale-press", run ? "h-control-sm gap-1 px-3 text-sm" : "size-control-sm")}
          >
            {state === "stop" ? <Stop className="size-icon-sm" /> : state === "resume" ? <PlayTriangle /> : run ? W.run : asNew ? <ArrowUpRight data-slot="send-new-session" /> : <ArrowUp />}
          </Button>
        }
      />
      <TooltipContent side="bottom">{tip}</TooltipContent>
    </Tooltip>
  );
}
