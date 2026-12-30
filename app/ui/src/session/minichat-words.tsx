// What a minichat's strip says: what waits for the user, what is done now, or the last reply; and in short, on its edge.
import { type ReactNode, useEffect, useSyncExternalStore } from "react";

import { type Board, drawingStep } from "../../../shared/mockup";
import { drawerOf, isDone, newsOf, type RoundDesign } from "../../../shared/rounds";
import type { DrawingStep } from "../../../shared/rows";
import { liveLine, REFRESHING_MEMORY, STILL_STARTING } from "../../../shared/session/turn";
import { store } from "../../../shared/store";
import { statusLineOf } from "../../../shared/thread-rows";
import { cx } from "../components/cx";
import { useRow } from "../daemon";
import { SidebarSpinner } from "../icons";
import { useFeaturesOf } from "../mockup/board";
import { Since, useDrawer } from "../mockup/card";
import { useRoundDesigns } from "../mockup/round-cards";
import type { Source } from "../thread/thread";
import { useDecisions } from "./decisions";
import type { Size } from "./minichat-place";
import { useOnItsWay } from "./sent";

export type Sign = { kind: "working" | "news" | "needs"; words: string } | null;

/** The last reply seen of each chat, by its id; "" for one that had none yet. */
const seen = store<Readonly<Record<string, string>>>({});

/** A reply as one line: its words, without its marks and code blocks. */
const plain = (text: string) =>
  text
    .replace(/^\s*```[^]*?(^\s*```|(?![^]))/gm, " ")
    .replace(/^\s*(#+ |> |[-*] |\d+\. )|\*\*|`/gm, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim() || "Latest reply";

/** What is being made of a board's designs: `step` is what their worker does now. */
function making(board: Board, designs: readonly RoundDesign[], step?: DrawingStep | null) {
  if (newsOf(board)?.now === "building") {
    const built = designs.find(({ is }) => is === "building");
    return { words: `Building ${built?.frame.name ?? "it"}`, at: built?.at };
  }
  const now = designs.find(({ step }) => step);
  const words = drawingStep(step ?? now?.step ?? { kind: "drawing", name: board.title });
  return { words, at: now?.at, count: designs.length > 1 ? `${designs.filter(isDone).length} of ${designs.length}` : undefined };
}

const Dot = ({ className, label }: { className: string; label?: string }) => <span role={label && "img"} aria-label={label} aria-hidden={!label || undefined} className={cx("size-1.5 shrink-0 rounded-capsule", className)} />;

/** `active`: its tab is in front; else the chat is read where it is. `news`: what the tab itself has to say. `empty`: before any reply, while no field under it says so. */
export function useMinichatWords({ session = "", source, size, active, news, empty }: { session?: string; source: Source; size: Size; active: boolean; news?: string; empty: string }): { words: ReactNode; sign: Sign } {
  const row = useRow(session || undefined);
  const { approvals, questions } = useDecisions(session, source);
  const board = useFeaturesOf(session, (all) => all.find((each) => ["building", "drawing"].includes(newsOf(each)?.now ?? "")) ?? null);
  const designs = useRoundDesigns(board, (board && newsOf(board)?.round) ?? 0);
  const { step } = useDrawer({ worker: drawerOf(board)?.id });
  const sending = useOnItsWay(session);
  // The newest rows only: after a find the thread can hold an older stretch.
  const newest = () => {
    const thread = source.get();
    return thread?.id === session && thread.after == null ? thread : null;
  };
  const reply = useSyncExternalStore(source.subscribe, () => {
    const last = newest()?.items.findLast((item) => item.kind === "message" && !item.hidden);
    return last?.kind === "message" && last.role === "assistant" && !last.streaming && last.text.trim() ? last : null;
  });
  const failed = useSyncExternalStore(source.subscribe, () => newest()?.turns.at(-1)?.status === "failed");
  const here = useSyncExternalStore(source.subscribe, () => newest() !== null);

  const open = size === "chat";
  const wrote = size === "write" || open;
  const last = useSyncExternalStore(seen.subscribe, () => seen.get()[session]);
  const see = (id: string) => seen.get()[session] !== id && seen.set({ ...seen.get(), [session]: id });
  useEffect(() => void (here && (reply ? (last === undefined || !active || open) && see(reply.id) : last === undefined && see(""))), [here, reply?.id, last, active, open]);
  useEffect(() => void (reply && wrote && see(reply.id)), [wrote]);
  const fresh = reply !== null && last !== undefined && last !== reply.id;

  const status = statusLineOf(row);
  if (approvals.length > 0 || questions.length > 0) {
    const asked = size === "line" && approvals.length === 0 ? questions[0]?.items[0]?.text : undefined;
    return { sign: { kind: "needs", words: "Needs you" }, words: <><Dot className="bg-warning" /><span role="status" className="min-w-0 truncate">{asked || "Waiting for your answer"}</span></> };
  }
  if (status && !status.live) return { sign: { kind: "needs", words: "Needs you" }, words: <><Dot className="bg-warning" /><span role="status" className="min-w-0 truncate">{status.words}</span></> };
  if (board || status || sending || row?.mark === "working") {
    const kind = liveLine(row?.state, row?.optimizing);
    const now: { words: string; at?: number; count?: string } = status ? status : board ? making(board, designs, step) : { words: kind === "refreshing" ? REFRESHING_MEMORY : kind === "starting" ? STILL_STARTING : "Thinking" };
    return {
      sign: { kind: "working", words: now.words },
      words: (
        <>
          <SidebarSpinner className="size-icon-sm shrink-0 motion-safe:animate-row-spin" />
          <span key={now.words} role="status" className="shimmer min-w-0 truncate" data-shimmer="">{now.words}</span>
          {now.count && <span className="shrink-0 text-muted-foreground tabular-nums">{now.count}</span>}
          {now.at !== undefined && <span className="minichat-mid shrink-0"><Since at={now.at} /></span>}
        </>
      ),
    };
  }
  const sign: Sign = fresh ? { kind: "news", words: "New reply" } : null;
  if (open) return { sign, words: <span className="min-w-0 truncate text-muted-foreground">{row?.title}</span> };
  if (news) return { sign, words: <><Dot className="bg-link" /><span role="status" className="min-w-0 truncate">{news}</span></> };
  if (!reply) return { sign, words: <span className={size === "line" ? "truncate text-placeholder" : "sr-only"}>{empty}</span> };
  return { sign, words: <>{fresh && <Dot className="bg-link" label="New reply" />}<span className={cx("min-w-0 truncate", failed ? "text-destructive" : !fresh && "text-muted-foreground")}>{plain(reply.text)}</span></> };
}
