// The minichat over the canvas: the session's own chat, its composer at the bottom centre and the canvas's tools under
// it. Its thread shows over the composer while the whole chat is open; until then the latest reply does (reply.tsx).
import { type ReactNode, useContext, useEffect, useLayoutEffect, useRef } from "react";

import { ComposerPill } from "../components/composer/composer";
import { inField, OVERLAYS } from "../components/composer/decision-parts";
import { cx } from "../components/cx";
import { Comment, Cursor, HandRaised } from "../icons";
import { Chat } from "../icons/thread";
import { ChatHost } from "../shell/tab-views";
import { pickEl, setView, useBoard, useSession, useView, viewOf } from "./board";

/** Goes one step back, the nearest first; false with nowhere left to go. `outside`: Escape wasn't pressed in the chat. */
function stepBack(session: string, page: Element, outside: boolean): boolean {
  const { comment, draft, selection, chat, tool } = viewOf(session);
  if (comment !== null || draft || (outside && selection.length > 0)) {
    setView(session, { comment: null, draft: null });
    if (outside) pickEl(session, null, "drop");
    // Only a reply on show: a newer one, a turn or the whole chat may have taken its place.
  } else if (page.querySelector(".minichat-reply")) setView(session, { reading: null });
  else if (chat) setView(session, { chat: false });
  else if (tool !== "select") setView(session, { tool: "select" });
  else return false;
  return true;
}

/** `active`: the board's tab is the one shown; the session's mounted chat body moves in over the canvas. */
export function Minichat({ active }: { active: boolean }) {
  const session = useSession();
  const host = useContext(ChatHost);
  const board = useBoard((b) => b !== null);
  const open = useView((view) => view.chat);
  const tool = useView((view) => view.tool);
  const box = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // Leaving returns it to the Chat tab.
  useLayoutEffect(() => {
    if (!active || !board || !host || !body.current) return;
    return host(body.current);
  }, [active, board, host]);
  // Heard on the body: after the field's own Escape, before Stop's, which gets it once there's no step back left.
  useEffect(() => {
    if (!active) return;
    const key = (e: KeyboardEvent) => {
      const page = box.current?.closest("[role=tabpanel]");
      const target = e.target as Element;
      if (e.key !== "Escape" || e.defaultPrevented || !page || page.closest("[inert]") || document.querySelector(OVERLAYS)) return;
      if ((target !== document.body && !page.contains(target)) || target.closest("[data-slot=action-card]")) return;
      const outside = !target.closest("[data-minichat]");
      if ((outside && inField(target)) || !stepBack(session, page, outside)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    document.body.addEventListener("keydown", key);
    return () => document.body.removeEventListener("keydown", key);
  }, [active, session]);
  const item = (id: typeof tool, icon: ReactNode, label: string, key: string) => (
    <button type="button" aria-label={label} aria-pressed={tool === id} title={`${label}  ${key}`} onClick={() => setView(session, { tool: id })} className={cx("tool-btn cursor-pointer focus-visible:focus-ring", tool === id && "tool-on")}>
      {icon}
    </button>
  );
  return (
    <div ref={box} className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-end pb-3">
      {board && <div ref={body} data-minichat="" data-open={open ? "" : undefined} className="minichat home-composer flex min-h-0 w-full flex-1 flex-col" />}
      {/* Outside the chat, so V, H and C still pick a tool after a press here. */}
      <div className="canvas-chrome pointer-events-auto relative! flex items-center gap-1 p-1">
        {item("select", <Cursor />, "Select", "V")}
        {item("hand", <HandRaised />, "Hand", "H")}
        {item("comment", <Comment />, "Comment", "C")}
        {board && (
          <>
            <span className="mx-0.5 h-4 w-px bg-divider" />
            <ComposerPill aria-pressed={open} onClick={() => setView(session, { chat: !open })} className="h-8 px-3">
              <Chat />
              {open ? "Hide chat" : "Show chat"}
            </ComposerPill>
          </>
        )}
      </div>
    </div>
  );
}
