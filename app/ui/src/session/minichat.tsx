// Reusable floating minichat overlay (Mockups tab and Note tab): composer at the bottom centre till it's dragged elsewhere
// or folded into a ball (minichat-place.ts), the latest reply over it while closed, the whole thread over it when opened,
// Escape stepping back. Its bar hides and shows all of it; Expand and Collapse on its top edge, the thread.
import { createContext, type MouseEvent, type PointerEvent, type ReactNode, type Ref, useEffect, useRef, useSyncExternalStore } from "react";

import { tidy } from "../../../shared/markdown";
import { liveLine } from "../../../shared/session/turn";
import { statusLineOf } from "../../../shared/thread-rows";
import { ComposerPill } from "../components/composer/composer";
import { inField } from "../components/composer/decision-parts";
import { RailItem } from "../components/composer/rail";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { LiveLine, WorkingMark } from "../components/thread/message";
import { WorkingLine } from "../components/thread/work";
import { useRow } from "../daemon";
import { X } from "../icons";
import { Chat, ChevronUp } from "../icons/thread";
import { Markdown } from "../thread/markdown";
import { AnswerRefs } from "../thread/refs";
import type { Source } from "../thread/thread";
import { useMinichatPlace } from "./minichat-place";

/** State shared between MiniChat and SessionComposer's LatestReply strip. */
export type MiniChatState = {
  open: boolean;
  reading: string | null;
  dismissed: string | null;
  onRead: (id: string | null) => void;
  onDismiss: (id: string) => void;
};

export const MiniChatContext = createContext<MiniChatState | null>(null);

// An empty listbox is Lexical's closed typeahead anchor on a note page, never an open menu.
const MINI_OVERLAYS = "[role=dialog], [role=menu], [role=listbox]:not(:empty), [data-slot=composer-menu]";

/** The empty part of the strips over the field, which drags the chat: never a button, a row, a card to answer or selected text. */
function onStrip({ target }: MouseEvent) {
  const strip = target instanceof Element && target.closest("[data-slot=composer-rail-item]:not([data-variant=decision])");
  if (!strip || target.closest("button, a, input, textarea, label, li, [contenteditable], [role=button], .minichat-reply")) return false;
  const picked = getSelection();
  return !picked || picked.isCollapsed || !picked.containsNode(target, true);
}

/**
 * Floating minichat shell: `.minichat` body above a bottom pill bar with optional `tools` and Hide chat / Show chat, which
 * folds all of it into its ball and back. Its own Expand / Collapse opens the thread or leaves the composer. Handles
 * Escape step-back while `active`. Its body stays mounted, folded or moved.
 */
export function MiniChat({
  session,
  active,
  open,
  onOpenChange,
  shown = true,
  bodyRef,
  tools,
  attached = false,
  ignoreOutsideField = true,
  onEscapeBefore,
  onEscapeAfter,
  onFoldReply,
  onToggle,
  children,
}: {
  /** The chat's session, whose state its ball shows. */
  session?: string;
  active: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shown?: boolean;
  bodyRef?: Ref<HTMLDivElement>;
  tools?: ReactNode;
  /** The bar is the chat's own, moving and folding with it; else it stays at the tab's foot. */
  attached?: boolean;
  ignoreOutsideField?: boolean;
  onEscapeBefore?: (outside: boolean) => boolean;
  onEscapeAfter?: (outside: boolean) => boolean;
  onFoldReply?: () => void;
  onToggle?: () => void;
  children?: ReactNode;
}) {
  const { tab, card, ball, folded, home, dragCard, dragBall, fold, unfold, dragged } = useMinichatPlace(open, active, shown, Boolean(tools) || shown);
  const away = folded !== null;
  const latest = useRef({ open, away, onOpenChange, ignoreOutsideField, onEscapeBefore, onEscapeAfter, onFoldReply });
  latest.current = { open, away, onOpenChange, ignoreOutsideField, onEscapeBefore, onEscapeAfter, onFoldReply };

  // Heard on the body: after the field's own Escape, before Stop's, which gets it once there's no step back left.
  useEffect(() => {
    if (!active) return;
    const key = (e: KeyboardEvent) => {
      const page = tab.current?.closest("[role=tabpanel], [data-slot=browser-chat]");
      const target = e.target as Element;
      if (e.key !== "Escape" || e.defaultPrevented || !page || page.closest("[inert]") || document.querySelector(MINI_OVERLAYS)) return;
      if ((target !== document.body && !page.contains(target)) || target.closest("[data-slot=action-card]")) return;
      const outside = !target.closest("[data-minichat]");
      const now = latest.current;
      if (outside && now.ignoreOutsideField && inField(target)) return;
      if (now.onEscapeBefore?.(outside)) {
        // handled before folding/closing chat
      } else if (!now.away && page.querySelector(".minichat-reply") && now.onFoldReply) {
        now.onFoldReply();
      } else if (!now.away && now.open) {
        now.onOpenChange(false);
      } else if (now.onEscapeAfter?.(outside)) {
        // handled after closing chat
      } else {
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    document.body.addEventListener("keydown", key);
    return () => document.body.removeEventListener("keydown", key);
  }, [active]);

  const toggle = onToggle ?? (() => onOpenChange(!open));
  const foot = (tools || shown) && (
    <div data-minichat-bar="" className="canvas-chrome pointer-events-auto relative! mb-3 flex shrink-0 items-center gap-1 self-center p-1">
      {tools}
      {tools && shown && <span className="mx-0.5 h-4 w-px bg-divider" />}
      {shown && (
        <ComposerPill aria-pressed={!away} onClick={(event) => (away ? unfold() : fold(attached && event.detail === 0))} className="h-8 px-3">
          <Chat />
          {away ? "Show chat" : "Hide chat"}
        </ComposerPill>
      )}
    </div>
  );

  return (
    <div ref={tab} className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-end">
      {shown && (
        <div
          ref={card}
          data-minichat=""
          data-open={open ? "" : undefined}
          data-folded={away ? "" : undefined}
          inert={away}
          className="minichat-card"
          onPointerDown={(event) => onStrip(event) && dragCard(event)}
          onMouseDown={(event) => onStrip(event) && event.preventDefault()}
        >
          {/* A press here leaves the keyboard where it is. */}
          <div className="minichat-grip" onMouseDown={(event) => event.preventDefault()}>
            <div title="Drag to move" className="minichat-handle" onPointerDown={(event: PointerEvent<HTMLElement>) => dragCard(event)} onDoubleClick={home} />
            <button type="button" aria-expanded={open} onClick={toggle} className="flex h-5 cursor-pointer items-center gap-1 rounded-capsule ps-1.5 pe-2 text-xs text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring svg:size-3">
              <ChevronUp className={cx(open && "rotate-180")} />
              {open ? "Collapse" : "Expand"}
            </button>
          </div>
          <div ref={bodyRef} data-open={open ? "" : undefined} className={cx("minichat home-composer", attached ? "contents" : "flex min-h-0 w-full flex-auto flex-col")}>
            {children}
          </div>
          {attached && foot}
        </div>
      )}
      {!attached && foot}
      {shown && <Ball ref={ball} session={session} since={folded} onPointerDown={dragBall} onClick={(event) => (event.detail > 0 && dragged.current) || unfold()} />}
    </div>
  );
}

/** The chat folded: its icon, or the working mark, and a dot once a reply came in `since` or something waits for the user. */
function Ball({ ref, session, since, onPointerDown, onClick }: { ref: Ref<HTMLButtonElement>; session: string | undefined; since: number | null; onPointerDown: (event: PointerEvent<HTMLElement>) => void; onClick: (event: MouseEvent) => void }) {
  const row = useRow(session);
  const waits = row?.mark === "needs" || row?.mark === "amber";
  const news = waits || (since !== null && (row?.finished ?? 0) > since);
  const working = row?.mark === "working";
  return (
    <TooltipIconButton ref={ref} tooltip={waits ? "Open chat, it needs you" : news ? "Open chat, new reply" : working ? "Open chat, working" : "Open chat"} side="top" variant={null} size={null} dot={news ? "bg-link" : undefined} data-folded={since !== null ? "" : undefined} className="minichat-ball" onPointerDown={onPointerDown} onClick={onClick}>
      {working && since !== null ? <WorkingMark /> : <Chat />}
    </TooltipIconButton>
  );
}

/** A reply as one line: its words, without its marks and code blocks. */
const plain = (text: string) =>
  text
    .replace(/^\s*```[^]*?(^\s*```|(?![^]))/gm, " ")
    .replace(/^\s*(#+ |> |[-*] |\d+\. )|\*\*|`/gm, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim() || "Latest reply";

/** What's new over a minichat's composer while the whole chat is closed: the agent at work, or its latest reply. */
export function LatestReplyView({
  id,
  row,
  source,
  working,
  waits,
  state,
}: {
  id: string;
  row: { state?: string; reason?: unknown } | undefined;
  source: Source;
  working: boolean;
  waits: boolean;
  state: MiniChatState;
}) {
  // The newest rows only: after a find the thread can hold an older stretch.
  const newest = () => {
    const thread = source.get();
    return thread?.id === id && thread.after == null ? thread : null;
  };
  const reply = useSyncExternalStore(source.subscribe, () => {
    const last = newest()?.items.findLast((item) => item.kind === "message" && !item.hidden);
    return last?.kind === "message" && last.role === "assistant" && !last.streaming ? last : null;
  });
  const turn = useSyncExternalStore(source.subscribe, () => {
    const last = newest()?.turns.at(-1);
    return last?.status === "running" || last?.held ? last.id : undefined;
  });
  if (state.open || waits) return null;
  if (working) {
    const status = statusLineOf(row);
    const line = liveLine(row?.state);
    if (!status && !line) return null;
    return (
      <RailItem label="Working">
        <div className="flex h-9 items-center px-4">{status ? <WorkingLine state={status.live ? "live" : "stalled"}>{status.words}</WorkingLine> : <LiveLine line={line} turn={turn} />}</div>
      </RailItem>
    );
  }
  if (!reply?.text.trim() || reply.id === state.dismissed) return null;
  const text = tidy(reply.text);
  const expanded = state.reading === reply.id;
  const toggle = () => state.onRead(expanded ? null : reply.id);
  return (
    <RailItem key={reply.id} label="Latest reply">
      <div className="group/reply relative flex items-end">
        {expanded ? (
          <div className="minichat-reply scroll-edge-fade edge-fade-group min-w-0 flex-1 overflow-y-auto py-3 ps-4 pe-2">
            <div data-chat className="text-chat wrap-break-word text-chat-foreground">
              <AnswerRefs text={text} done>
                <Markdown text={text} keep={`reply:${reply.id}`} />
              </AnswerRefs>
            </div>
          </div>
        ) : (
          <button type="button" aria-expanded={false} onClick={toggle} className="h-9 min-w-0 flex-1 cursor-pointer truncate ps-4 text-start text-sm text-chat-foreground focus-visible:focus-ring">
            {plain(text)}
          </button>
        )}
        {/* The arrow stays under the pointer as the reply opens and folds. */}
        <div className={cx("flex shrink-0 items-center gap-0.5 pe-1.5", expanded ? "flex-col pb-1" : "h-9")}>
          <TooltipIconButton tooltip="Dismiss" size="sm" className={cx("focus-visible:opacity-100 group-hover/reply:opacity-100", !expanded && "opacity-0")} onClick={() => state.onDismiss(reply.id)}>
            <X />
          </TooltipIconButton>
          <TooltipIconButton tooltip={expanded ? "Fold" : "Read it all"} size="sm" onClick={toggle}>
            <ChevronUp className={cx("transition-transform", expanded && "rotate-180")} />
          </TooltipIconButton>
        </div>
      </div>
    </RailItem>
  );
}
