// What's new over the canvas's composer while the whole chat is closed: the agent at work, or its latest reply.
import { useSyncExternalStore } from "react";

import { tidy } from "../../../shared/markdown";
import { liveLine } from "../../../shared/session/turn";
import { statusLineOf } from "../../../shared/thread-rows";
import { RailItem } from "../components/composer/rail";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { LiveLine } from "../components/thread/message";
import { WorkingLine } from "../components/thread/work";
import { X } from "../icons";
import { ChevronUp } from "../icons/thread";
import { Markdown } from "../thread/markdown";
import { AnswerRefs } from "../thread/refs";
import type { Source } from "../thread/thread";
import { setView, useViewOf } from "./board";

/** A reply as one line: its words, without its marks and code blocks. */
const plain = (text: string) =>
  text
    .replace(/^\s*```[^]*?(^\s*```|(?![^]))/gm, " ")
    .replace(/^\s*(#+ |> |[-*] |\d+\. )|\*\*|`/gm, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim() || "Latest reply";

/** `waits`: the user is asked something, which has the rail to itself. */
export function LatestReply({ id, row, source, working, waits }: { id: string; row: { state?: string; reason?: unknown } | undefined; source: Source; working: boolean; waits: boolean }) {
  const { chat, reading, dismissed } = useViewOf(id, (view) => view);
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
  if (chat || waits) return null;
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
  if (!reply?.text.trim() || reply.id === dismissed) return null;
  const text = tidy(reply.text);
  const open = reading === reply.id;
  const toggle = () => setView(id, { reading: open ? null : reply.id });
  return (
    <RailItem key={reply.id} label="Latest reply">
      <div className="group/reply relative flex items-end">
        {open ? (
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
        <div className={cx("flex shrink-0 items-center gap-0.5 pe-1.5", open ? "flex-col pb-1" : "h-9")}>
          <TooltipIconButton tooltip="Dismiss" size="sm" className={cx("focus-visible:opacity-100 group-hover/reply:opacity-100", !open && "opacity-0")} onClick={() => setView(id, { dismissed: reply.id, reading: null })}>
            <X />
          </TooltipIconButton>
          <TooltipIconButton tooltip={open ? "Fold" : "Read it all"} size="sm" onClick={toggle}>
            <ChevronUp className={cx("transition-transform", open && "rotate-180")} />
          </TooltipIconButton>
        </div>
      </div>
    </RailItem>
  );
}
