// The session's one chat over the web page in front, as it floats over Mockups: asked for by its shortcut, by "Ask
// Brigadier" on words selected in the page, or by Pick, whose picks wait in it to be sent.
import { type RefObject, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { useResting } from "../daemon";
import { X } from "../icons";
import { Cursor } from "../icons/settings";
import { keepFocus } from "../mockup/over";
import { useChips } from "../panel/chips";
import { MiniChat } from "../session/minichat";
import { raiseMinichat, sizeMinichat } from "../session/minichat-place";
import { ChatHost } from "../shell/tab-views";
import { HOME } from "../shell/tab-store";
import { keysOf, matches } from "../shortcuts";
import { filled } from "../splits/layout";
import { useBrowserDev } from "./dev";
import { followLayout } from "./follow";
import { closePageChat, keepPageChat, openPageChat, pageChatFocus, pageChats } from "./give";
import { type BrowserBounds, focusPage } from "./layer";
import { pickOff, togglePick } from "./pick";

type Props = { id: string; owner: string; area: RefObject<HTMLDivElement | null>; active: boolean };

export function PageChat({ ready, ...props }: Props & { ready: boolean }) {
  const { id, owner, active } = props;
  // None in its own pane of a split: the page has its chat beside it.
  const chat = useContext(ChatHost);
  const open = useSyncExternalStore(pageChats.subscribe, () => pageChats.get().has(owner));
  const picking = useBrowserDev(id).picking && !owner.startsWith(HOME);
  const picks = useChips(owner).filter((chip) => chip.kind === "pick" && chip.pick.tab === id).length;
  const close = () => {
    pickOff(id);
    closePageChat(owner);
    focusPage(id);
  };
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || !matches(event, "ask-page")) return;
    event.preventDefault();
    if (open && chat) close();
    else openPageChat(owner, id);
  });
  const resting = useResting();
  useEffect(() => {
    if (!active || resting || !ready) return;
    const key = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [active, resting, ready]);
  // Pick brings only its line up, out of the page's way.
  useLayoutEffect(() => void (picking && !open && sizeMinichat("page", "line")), [picking]);
  // A pick waits in the message box: it's brought up to be sent, and stays once Pick is over.
  const waited = useRef(picks);
  useEffect(() => {
    if (picking && picks > waited.current) chat ? (raiseMinichat("page"), keepPageChat(owner)) : filled.set(null);
    waited.current = picks;
  }, [picks, picking, owner]);
  // In the agents' layer, which lies over the pages and takes clicks: the app itself is clipped away there (hole.ts).
  const layer = document.getElementById("brigadier-agent-layer");
  return (open || picking) && chat && ready && layer ? createPortal(<Floating {...props} picking={picking} onClose={close} />, layer) : null;
}

/** Apart from the portal's owner, so its claim on the chat ends, and the chat goes home, before its place leaves the page. */
function Floating({ id, owner, area, active, picking, onClose }: Props & { picking: boolean; onClose: () => void }) {
  const host = useContext(ChatHost);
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
      data-owner={owner}
      data-rest={useResting() || undefined}
      inert={!shows}
      data-left={bounds?.x}
      data-top={bounds?.y}
      data-width={bounds?.width}
      data-height={bounds?.height}
      className={cx("mockup-over pointer-events-none absolute overflow-clip", !shows && "undrawn")}
    >
      <MiniChat
        over="page"
        session={owner}
        active={active}
        bodyRef={chat}
        news={picking ? "Click an element or drag a box" : undefined}
        tools={
          <>
            <TooltipIconButton tooltip="Close chat" shortcut={keysOf("ask-page")[0]} side="top" size="icon-round" className="size-7!" onClick={onClose}><X /></TooltipIconButton>
            <button type="button" aria-label="Pick" aria-pressed={picking} title={picking ? "Stop picking  Esc" : "Pick elements for the chat"} onMouseDown={keepFocus} onClick={() => togglePick(id)} className={cx("tool-btn cursor-pointer focus-visible:focus-ring", picking && "tool-on")}><Cursor /></button>
          </>
        }
      />
    </div>
  );
}
