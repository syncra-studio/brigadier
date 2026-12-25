// The session's one chat over the web page in front, as it floats over Mockups: asked for by its shortcut, or by "Ask
// Brigadier" on words selected in the page.
import { type RefObject, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { X } from "../icons";
import { setView, useViewOf } from "../mockup/board";
import { MiniChat } from "../session/minichat";
import { ChatHost } from "../shell/tab-views";
import { keysOf, matches } from "../shortcuts";
import { followLayout } from "./follow";
import { closePageChat, openPageChat, pageChatFocus, pageChats } from "./give";
import { type BrowserBounds, focusPage } from "./layer";

type Props = { id: string; owner: string; area: RefObject<HTMLDivElement | null>; active: boolean };

export function PageChat({ ready, ...props }: Props & { ready: boolean }) {
  const { id, owner, active } = props;
  const on = useSyncExternalStore(pageChats.subscribe, () => pageChats.get().has(owner));
  const close = () => {
    closePageChat(owner);
    focusPage(id);
  };
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || !matches(event, "ask-page")) return;
    event.preventDefault();
    if (on) close();
    else openPageChat(owner);
  });
  useEffect(() => {
    if (!active || !ready) return;
    const key = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [active, ready]);
  // In the agents' layer, which lies over the pages and takes clicks: the app itself is clipped away there (hole.ts).
  const layer = document.getElementById("brigadier-agent-layer");
  return on && ready && layer ? createPortal(<Floating {...props} onClose={close} />, layer) : null;
}

/** Apart from the portal's owner, so its claim on the chat ends, and the chat goes home, before its place leaves the page. */
function Floating({ owner, area, active, onClose }: Props & { onClose: () => void }) {
  const host = useContext(ChatHost);
  const open = useViewOf(owner, (view) => view.chat);
  const wants = useSyncExternalStore(pageChatFocus.subscribe, pageChatFocus.get) === owner;
  const chat = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState<BrowserBounds | null>(null);
  const shows = active && bounds !== null;

  useLayoutEffect(() => {
    const element = area.current;
    if (!active || !element) return;
    return followLayout(() => [element], () => {
      const { left: x, top: y, width, height } = element.getBoundingClientRect();
      const next = !element.closest("[inert]") && width > 0 && height > 0 ? { x, y, width, height } : null;
      // Heard at every change on screen, a reply being written too: drawn again only once it moved.
      setBounds((was) => (was && next && was.x === x && was.y === y && was.width === width && was.height === height ? was : next));
    });
  }, [active, area]);

  // The session's one chat moves in over its page while that's in front, and again once it shows: a place not drawn yet
  // can't take the keyboard the chat had.
  useLayoutEffect(() => (active && host && chat.current ? host(chat.current) : undefined), [active, shows, host]);

  useEffect(() => {
    if (!wants || !shows) return;
    pageChatFocus.set(null);
    // The page lets go of the keyboard first, or it keeps the keys.
    focusPage(null);
    chat.current?.querySelector<HTMLElement>("[data-slot=composer-field] [contenteditable]")?.focus({ preventScroll: true });
  }, [wants, shows]);

  return (
    <div
      data-slot="browser-chat"
      inert={!shows}
      data-left={bounds?.x}
      data-top={bounds?.y}
      data-width={bounds?.width}
      data-height={bounds?.height}
      className={cx("mockup-over pointer-events-none absolute overflow-clip", !shows && "undrawn")}
    >
      <MiniChat
        session={owner}
        active={active}
        open={open}
        onOpenChange={(next) => setView(owner, { chat: next })}
        bodyRef={chat}
        onFoldReply={() => setView(owner, { reading: null })}
        tools={<TooltipIconButton tooltip="Close chat" shortcut={keysOf("ask-page")[0]} onClick={onClose}><X /></TooltipIconButton>}
      />
    </div>
  );
}
