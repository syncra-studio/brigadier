import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { threadSource, useHasRows, useRow } from "../daemon";
import { Chat, Minus, Spinner, X } from "../icons";
import { HOME } from "../shell/tab-store";
import type { Source } from "../thread/thread";
import { usePutBackAsked } from "./side";

export type DockLook = "compact" | "expanded" | "minimised";

/** The last answer's words, plain, for the compact dock's Response ready. */
function useLastAnswer(chat: string | undefined, source: Source): string {
  const session = useSyncExternalStore(source.subscribe, source.get);
  if (!chat || session?.id !== chat) return "";
  const last = session.items.findLast((item) => item.kind === "message" && item.role === "assistant");
  return last?.kind === "message" ? last.text.replace(/[`*_#>[\]]/g, "").replace(/\(https?:[^)]*\)/g, "") : "";
}

/**
 * A chat floating over a page at its bottom end: the Pull Requests page's review chat [D237] and a note's [D281]. It
 * sends without leaving the page; its header folds it between the composer alone (compact) and its thread above the
 * composer (expanded), and "—" minimises it to a round button. `kept`: how it was left, and its setter. `actions`: the
 * page's own buttons in its header; `onRestore`: the round button was pressed.
 */
export function ChatDock({ chat, title, kept: [kept, setLook], source = threadSource, actions, onRestore, children }: { chat: string | undefined; title: string; kept: readonly [DockLook, (look: DockLook) => void]; source?: Source; actions?: ReactNode; onRestore?: () => void; children: ReactNode }) {
  // With no thread yet there's nothing to expand to.
  const look: DockLook = !chat && kept === "expanded" ? "compact" : kept;
  const hasRows = useHasRows();
  const row = useRow(chat);
  const running = row?.mark === "working";
  const answer = useLastAnswer(chat, source);
  // An answer that lands while the thread is out of sight is Response ready until it's looked at or dismissed.
  const [ready, setReady] = useState(false);
  const finished = row?.finished ?? 0;
  // Counted from the first read of this chat's row, so an answer from before it showed here isn't new.
  const shown = row?.id;
  const seen = useRef<{ chat: string | undefined; finished: number } | null>(hasRows ? { chat: shown, finished } : null);
  useEffect(() => {
    if (!hasRows) return;
    const was = seen.current;
    if (!was || was.chat !== shown) setReady(false);
    else if (finished > was.finished && look !== "expanded") setReady(true);
    seen.current = { chat: shown, finished };
  }, [shown, finished, hasRows]);
  useEffect(() => void (look === "expanded" && setReady(false)), [look]);
  // Fix, Review and Add to chat put words in its composer: it comes forward to show them.
  const asked = usePutBackAsked();
  useEffect(() => {
    if (asked && asked.source === (chat ?? HOME) && look === "minimised") setLook("compact");
  }, [asked?.n]);
  if (look === "minimised") {
    return (
      <div className="review-dock-place pointer-events-none absolute z-20 flex justify-end">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={`Restore floating chat: ${title}`}
                onClick={() => (setLook("compact"), onRestore?.())}
                className="pointer-events-auto relative flex size-9 cursor-pointer items-center justify-center rounded-capsule bg-popover text-foreground shadow-summary hover:bg-muted focus-visible:focus-ring svg:size-icon-md"
              />
            }
          >
            {running ? <Spinner className="motion-safe:animate-spin" /> : <Chat />}
            {ready && <span aria-label="Unread response" className="absolute end-1 top-1 size-2 rounded-capsule bg-link" />}
          </TooltipTrigger>
          <TooltipContent side="left">Restore floating chat</TooltipContent>
        </Tooltip>
      </div>
    );
  }
  const expandable = Boolean(chat);
  const fold = expandable && (look === "expanded" ? "cursor-s-resize" : "cursor-n-resize");
  return (
    <section data-dock={look} aria-label={title} className="review-dock review-dock-place absolute z-20 flex flex-col rounded-dock glass p-1.5">
      <header
        onClick={() => expandable && setLook(look === "expanded" ? "compact" : "expanded")}
        className={cx("flex h-tab-bar shrink-0 items-center gap-1.5", look === "expanded" ? "px-3" : "mx-1.5 border-b border-border px-2", fold)}
      >
        <TooltipIconButton
          tooltip="Minimize chat"
          look="round"
          onClick={(event) => {
            event.stopPropagation();
            setLook("minimised");
          }}
        >
          <Minus />
        </TooltipIconButton>
        <h2 className="min-w-0 flex-1 truncate text-base font-medium text-muted-foreground">
          {/* The header's fold, for the keyboard too: its click reaches the header's. */}
          {expandable ? (
            <button type="button" aria-expanded={look === "expanded"} className={cx("max-w-full truncate rounded-sm focus-visible:focus-ring", fold)}>
              {title}
            </button>
          ) : (
            title
          )}
        </h2>
        {actions && (
          <span className="contents" onClick={(event) => event.stopPropagation()}>
            {actions}
          </span>
        )}
        {running ? <Spinner aria-label="Running" className="size-icon-sm text-muted-foreground motion-safe:animate-spin" /> : ready && <span aria-label="Unread response" className="size-2 rounded-capsule bg-link" />}
      </header>
      {look === "compact" && chat && (running || ready) && (
        <div className="relative mx-1.5 flex min-w-0 items-start gap-2 border-b border-border">
          <button type="button" onClick={() => setLook("expanded")} className="min-w-0 flex-1 cursor-pointer px-2.5 py-3 text-start text-sm">
            <span className="block text-muted-foreground">{running ? "Working…" : "Response ready"}</span>
            {!running && answer && <span className="mt-0.5 line-clamp-2 text-foreground">{answer}</span>}
          </button>
          {!running && (
            <TooltipIconButton tooltip="Dismiss" look="round" className="mt-2.5" onClick={() => setReady(false)}>
              <X />
            </TooltipIconButton>
          )}
        </div>
      )}
      {/* Its thread and composer, the thread shown only while expanded (theme.css review-dock). */}
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </section>
  );
}
