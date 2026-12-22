// The minichat over the canvas and full screen: the session's own mounted chat (moved in via ChatHost, never copied),
// with Hand and Point tools on the canvas and Point in full screen.
import { type ReactNode, useContext, useLayoutEffect, useRef } from "react";

import { featureId } from "../../../shared/board";
import { cx } from "../components/cx";
import { Cursor, HandRaised } from "../icons";
import { MiniChat } from "../session/minichat";
import { ChatHost } from "../shell/tab-views";
import { pickEl, setView, useBoard, useFeature, useSession, useView, viewOf, type Tool } from "./board";

/** `active`: this area's tab is the one in front; the session's mounted chat body moves in over it. */
export function Minichat({ active, full = false }: { active: boolean; full?: boolean }) {
  const session = useSession();
  const feature = useFeature();
  const fid = useBoard((b) => (b ? featureId(b) : (feature ?? 0)));
  const host = useContext(ChatHost);
  const open = useView((view) => view.chat);
  const tool = useView((view) => view.tool);
  const body = useRef<HTMLDivElement>(null);

  // Claim the session's one mounted chat body while this Mockups tab is in front.
  useLayoutEffect(() => {
    if (!active || !host || !body.current) return;
    return host(body.current);
  }, [active, host]);

  const toggle = (id: Exclude<Tool, "live">) => setView(session, (view) => ({ tool: view.tool === id ? "live" : id }));

  const item = (id: Exclude<Tool, "live">, icon: ReactNode, label: string, key: string) => (
    <button
      type="button"
      aria-label={label}
      aria-pressed={tool === id}
      title={`${label}  ${key}`}
      onClick={() => toggle(id)}
      className={cx("tool-btn cursor-pointer focus-visible:focus-ring", tool === id && "tool-on")}
    >
      {icon}
    </button>
  );

  return (
    <MiniChat
      active={active}
      open={open}
      onOpenChange={(chat) => setView(session, { chat })}
      shown
      bodyRef={body}
      onEscapeBefore={(outside) => {
        const view = viewOf(session);
        if (view.tool === "point") {
          setView(session, { tool: "live" });
          return true;
        }
        if (outside && view.selection.length > 0) {
          pickEl(session, null, "drop");
          return true;
        }
        return false;
      }}
      onFoldReply={() => setView(session, { reading: null })}
      onEscapeAfter={() => {
        const view = viewOf(session);
        if (view.tool !== "live") {
          setView(session, { tool: "live" });
          return true;
        }
        if (view.focused[fid] || document.activeElement?.tagName === "IFRAME") {
          (document.activeElement as HTMLElement | null)?.blur();
          setView(session, (now) => ({ focused: { ...now.focused, [fid]: null } }));
          return true;
        }
        if (view.full[fid]) {
          setView(session, (now) => ({ full: { ...now.full, [fid]: null } }));
          return true;
        }
        return false;
      }}
      tools={
        <>
          {!full && item("hand", <HandRaised />, "Hand", "H")}
          {item("point", <Cursor />, "Point", "P")}
        </>
      }
    />
  );
}
