// The minichat over the canvas: the session's own chat, its composer at the bottom centre and the canvas's tools under
// it. Its thread shows over the composer while the whole chat is open; until then the latest reply does (reply.tsx).
import { type ReactNode, useContext, useLayoutEffect, useRef } from "react";

import { cx } from "../components/cx";
import { Comment, Cursor, HandRaised } from "../icons";
import { MiniChat } from "../session/minichat";
import { ChatHost } from "../shell/tab-views";
import { pickEl, setView, useBoard, useSession, useView, viewOf } from "./board";

/** `active`: the board's tab is the one shown; the session's mounted chat body moves in over the canvas. */
export function Minichat({ active }: { active: boolean }) {
  const session = useSession();
  const host = useContext(ChatHost);
  const board = useBoard((b) => b !== null);
  const open = useView((view) => view.chat);
  const tool = useView((view) => view.tool);
  const body = useRef<HTMLDivElement>(null);
  // Leaving returns it to the Chat tab.
  useLayoutEffect(() => {
    if (!active || !board || !host || !body.current) return;
    return host(body.current);
  }, [active, board, host]);

  const item = (id: typeof tool, icon: ReactNode, label: string, key: string) => (
    <button type="button" aria-label={label} aria-pressed={tool === id} title={`${label}  ${key}`} onClick={() => setView(session, { tool: id })} className={cx("tool-btn cursor-pointer focus-visible:focus-ring", tool === id && "tool-on")}>
      {icon}
    </button>
  );

  return (
    <MiniChat
      active={active}
      open={open}
      onOpenChange={(chat) => setView(session, { chat })}
      shown={board}
      bodyRef={body}
      onEscapeBefore={(outside) => {
        const { comment, draft, selection } = viewOf(session);
        if (comment === null && !draft && !(outside && selection.length > 0)) return false;
        setView(session, { comment: null, draft: null });
        if (outside) pickEl(session, null, "drop");
        return true;
      }}
      onFoldReply={() => setView(session, { reading: null })}
      onEscapeAfter={() => {
        if (viewOf(session).tool === "select") return false;
        setView(session, { tool: "select" });
        return true;
      }}
      tools={
        <>
          {item("select", <Cursor />, "Select", "V")}
          {item("hand", <HandRaised />, "Hand", "H")}
          {item("comment", <Comment />, "Comment", "C")}
        </>
      }
    />
  );
}
