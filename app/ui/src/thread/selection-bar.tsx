import { memo, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { quoteChip } from "../../../shared/chips";
import { type ForkOffer, forkRefused } from "../../../shared/session/fork";
import { SessionOfThread } from "../accounts/limit";
import { Button } from "../components/button";
import { CopyButton } from "../components/copy-button";
import { showToast } from "../components/toast";
import { spacingPx } from "../components/tooltip";
import { ask, useRow } from "../daemon";
import { startFork } from "../home/start";
import { ArrowUpRight, Chat } from "../icons";
import { addChip } from "../panel/chips";
import { putBack } from "../session/side";
import type { Source } from "./thread";

/** Words picked in one reply: its row, and where they start and end in the reply's text, which holds while more is written under them. */
type Pick = { row: string; start: number; end: number; back: boolean; said: string };

const elementOf = (node: Node) => (node instanceof Element ? node : node.parentElement);

/** What's selected, when it's all in one reply of `root`. */
function picked(root: HTMLElement): { range: Range; pick: Pick } | null {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0).cloneRange();
  const words = range.toString().trim();
  const reply = elementOf(range.startContainer)?.closest("[data-chat]") ?? elementOf(range.endContainer)?.closest("[data-chat]");
  const row = reply?.closest<HTMLElement>("[data-step],[data-item]");
  if (!words || !reply || !row || !root.contains(reply)) return null;
  const back = selection.anchorNode !== range.startContainer || selection.anchorOffset !== range.startOffset;
  // A triple click on the last paragraph ends at the start of what's under the reply: only the reply's part counts.
  if (!reply.contains(range.startContainer)) range.setStart(reply, 0);
  if (!reply.contains(range.endContainer)) range.setEnd(reply, reply.childNodes.length);
  const said = range.toString();
  if (said.trim() !== words) return null;
  const before = document.createRange();
  before.setStart(reply, 0);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  return { range, pick: { row: row.dataset.step ?? row.dataset.item!, start, end: start + said.length, back, said } };
}

const same = (a: Pick | null, b: Pick | null) => a === b || (a !== null && b !== null && a.row === b.row && a.start === b.start && a.said === b.said);

/** Selects `pick` again after its reply was drawn again under it, if its words are still there. */
function reselect(root: HTMLElement, pick: Pick): void {
  const id = CSS.escape(pick.row);
  const reply = root.querySelector(`[data-step="${id}"] [data-chat],[data-item="${id}"] [data-chat]`);
  if (!reply) return;
  const range = document.createRange();
  const texts = document.createTreeWalker(reply, NodeFilter.SHOW_TEXT);
  let [at, started] = [0, false];
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const length = node.nodeValue!.length;
    if (!started && at + length > pick.start) {
      range.setStart(node, pick.start - at);
      started = true;
    }
    if (started && at + length >= pick.end) {
      range.setEnd(node, pick.end - at);
      break;
    }
    at += length;
  }
  if (range.toString() !== pick.said) return;
  const [from, to] = [[range.startContainer, range.startOffset] as const, [range.endContainer, range.endOffset] as const];
  getSelection()?.setBaseAndExtent(...(pick.back ? to : from), ...(pick.back ? from : to));
}

/**
 * By words selected in a reply: Ask here and Ask in a side chat, which quote them to the agent, and Copy. It shows once
 * the pointer is up, and leaves on Esc, a scroll or a press elsewhere.
 */
export const SelectionBar = memo(function SelectionBar({ source, scroller }: { source: Source; scroller: () => HTMLElement | null }) {
  const session = useContext(SessionOfThread);
  const row = useRow(session?.id);
  const [shown, setShown] = useState<{ pick: Pick; text: string } | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const place = useRef(() => {});
  /** Over the selection's part in view, else under it (over the composer when need be), whole in the window. */
  place.current = () => {
    const root = scroller();
    const now = root && picked(root);
    if (!root || !now || !bar.current) return;
    const pane = root.getBoundingClientRect();
    const words = now.range.getBoundingClientRect();
    const [top, bottom] = [Math.max(words.top, pane.top), Math.min(words.bottom, pane.bottom)];
    // Out of view, or its tab hidden.
    if (bottom <= top) return setShown(null);
    const { offsetWidth: width, offsetHeight: height } = bar.current;
    const gap = spacingPx() * 2;
    const over = top - gap - height;
    const middle = (Math.max(words.left, pane.left) + Math.min(words.right, pane.right)) / 2;
    bar.current.dataset.top = String(Math.round(over >= pane.top ? over : Math.min(bottom + gap, innerHeight - height - gap)));
    bar.current.dataset.left = String(Math.round(Math.max(gap, Math.min(middle - width / 2, innerWidth - width - gap))));
  };
  useEffect(() => {
    let pick: Pick | null = null;
    let pressed = false;
    /** The press under way changed the selection. */
    let touched = false;
    // Writing more of a reply replaces its last words' text, which drops a selection in them: put back before it's drawn,
    // unless a field has taken the focus, and the selection with it.
    const written = new MutationObserver(() => {
      const root = scroller();
      if (root && pick && !document.activeElement?.matches("input, textarea, [contenteditable=true]") && !same(picked(root)?.pick ?? null, pick)) reselect(root, pick);
    });
    const show = () => setShown(pick && { pick, text: getSelection()!.toString() });
    const changed = () => {
      touched = true;
      const root = scroller();
      const now = (root && picked(root)?.pick) ?? null;
      if (same(now, pick)) return;
      if (root && now && !pick) written.observe(root, { childList: true, characterData: true, subtree: true });
      if (!now) written.disconnect();
      pick = now;
      if (!pressed) show();
    };
    const down = (event: PointerEvent) => {
      if (bar.current?.contains(event.target as Node)) return;
      pressed = event.button === 0;
      touched = false;
      pick = null;
      written.disconnect();
      setShown(null);
    };
    const up = () => {
      if (!pressed) return;
      pressed = false;
      // The click that ends a press may still clear the selection.
      setTimeout(() => {
        if (pressed) return;
        // A press where nothing can be selected keeps the old selection, but it's still a press elsewhere.
        const kept = !touched;
        changed();
        if (kept) setShown(null);
        else show();
      });
    };
    document.addEventListener("selectionchange", changed);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    return () => {
      written.disconnect();
      document.removeEventListener("selectionchange", changed);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
    };
  }, [scroller]);
  useLayoutEffect(() => place.current(), [shown]);
  const open = shown !== null;
  useEffect(() => {
    if (!open) return;
    const hide = () => setShown(null);
    const key = (event: KeyboardEvent) => {
      const inside = bar.current?.contains(document.activeElement);
      if (event.key === "Escape") {
        // Only the bar's: it doesn't also stop the turn.
        event.preventDefault();
        event.stopImmediatePropagation();
        hide();
      } else if (event.key === "Tab" && !inside) {
        event.preventDefault();
        bar.current?.querySelector<HTMLElement>("button:enabled")?.focus();
      } else if (!inside && !event.metaKey && !event.ctrlKey && !event.shiftKey && !["Meta", "Control", "Alt"].includes(event.key)) hide();
    };
    // The thread following its end moves it along, and slides there with no event to tell it; the user's own scroll hides it.
    let [last, frame] = ["", 0];
    const follow = () => {
      const selection = getSelection();
      const words = selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
      const now = [words?.top, words?.left, words?.right, words?.bottom, innerWidth, innerHeight].join();
      if (now !== last) place.current();
      last = now;
      frame = requestAnimationFrame(follow);
    };
    follow();
    window.addEventListener("keydown", key, true);
    window.addEventListener("wheel", hide, { capture: true, passive: true });
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("wheel", hide, true);
      cancelAnimationFrame(frame);
    };
  }, [open]);
  if (!shown) return null;

  const { pick, text } = shown;
  /** The words as a chip on the composer `to` gives, which takes the focus with its draft kept. */
  const quote = (to: (turn: string, give: (id: string) => void) => void) => {
    setShown(null);
    const item = source.get()?.items.find((each) => each.id === pick.row);
    if (item?.kind !== "message") return;
    to(item.turnId, (id) => {
      addChip(id, quoteChip(text, item));
      putBack(id, "", true);
    });
  };
  const aside = () =>
    quote((turn, give) =>
      ask({ op: "run", args: ["fork", session!.id, "--check", turn] }, (reply: Record<string, any>) => {
        if (!reply.ok) return showToast(forkRefused(reply, "Couldn't open a side chat"), { tone: "error" });
        const offer = reply as unknown as ForkOffer;
        give(startFork(session!.id, row?.project ?? null, turn, offer.default, offer.fingerprint, `Fork of ${row?.title ?? ""}`));
      }),
    );
  return createPortal(
    <div
      ref={bar}
      role="toolbar"
      aria-label="Selected words"
      // A press on it leaves the selection as it is.
      onMouseDown={(event) => event.preventDefault()}
      className="note-at fixed z-popup flex items-center gap-0.5 rounded-capsule bg-popover p-1 text-foreground shadow-overlay ring ring-border motion-safe:animate-fade-in"
    >
      {session && (
        <>
          <Button size="sm" variant="ghost" disabled={session.offline} onClick={() => quote((_, give) => give(session.id))}>
            <Chat />
            Ask here
          </Button>
          {/* A note's own chat is one already. */}
          {!row?.noteChat && (
            <Button size="sm" variant="ghost" disabled={session.offline} onClick={aside}>
              <ArrowUpRight />
              Ask in a side chat
            </Button>
          )}
          <span aria-hidden className="mx-0.5 h-4 w-px bg-divider" />
        </>
      )}
      <CopyButton text={text} size="icon-md" side="top" />
    </div>,
    document.body,
  );
});
