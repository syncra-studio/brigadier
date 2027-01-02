import { type ReactNode, useContext } from "react";

import { SessionOfThread } from "../../accounts/limit";
import { useThreadId } from "../../daemon";
import { useFamilyRows } from "../../daemon-hooks";
import { Lightbulb, Mcp, TextShorterConcise } from "../../icons";
import type { Item, Turn, Work, WorkFold } from "../../thread/item";
import { type Group, isLive, workKey } from "../../thread/lines";
import { headOf, idleWords } from "../../../../shared/blocks";
import type { Row } from "../../../../shared/rows";
import type { liveLine } from "../../../../shared/session/turn";
import { REFRESHED, REFRESHED_NOTE, refreshCount } from "../../../../shared/compaction";
import type { Refresh } from "../../../../shared/refreshes";
import { sentAt, workHeaderWords } from "../../../../shared/words";
import { type GroupMeta, thoughtTitle } from "../../../../shared/thread-rows";
import { useSecond } from "../../thread/words";
import { useKept } from "../../thread/kept";
import { showRow } from "../../thread/place";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../collapsible";
import { cx } from "../cx";
import { Markdown } from "../../thread/markdown";
import { AnswerRefs } from "../../thread/refs";
import { Chevron, OpeningRow, ROW, StepIcon, STEPS, SURFACE_ICONS, TOGGLE, Words } from "./activity-row";
import { waitsOnWorkers, workHeaderStats } from "../../../../shared/workers";
import { LiveLine, WorkingMark } from "./message";
import { LiveTurn, SwapIcon } from "./swap";

const RULE = "flex w-fit max-w-full items-center";
// One line at any width: a ticking label that wraps would change the row's height every second.
const LABEL = "min-w-0 truncate text-sm leading-5.25 text-faint-foreground tabular-nums";

/**
 * Over a turn's work, with no hairline [D93]: "Working for 12s" ticking from the turn's start, never reset [D128], with what it
 * waits on, a count per kind: "· 2 workers · 1 subagent running", "· 1 worker paused" [D67, D550, D553], and
 * "· waiting for you" while it waits on the user's answer, a worker's or subagent's too [D551]; held 30 minutes with no
 * word from any of them, "· no activity for 30 min" [D552]. Then "Worked for 3m 4s ›" (with "· waited for 1m 2s" when
 * it waited), which opens and shuts the turn's folded work, as it runs too [D93]. "· waiting for 2 workers" shimmers: not stopped.
 */
export function WorkHeader({ turn, work, fold, toggleKey, waiting, open, onToggle }: { turn: Turn; work: Work | undefined; fold?: WorkFold; toggleKey?: string; waiting?: boolean; open: boolean | null; onToggle: (id: string) => void }) {
  const live = turn.status === "running" || Boolean(turn.held);
  const now = useSecond(live || Boolean(turn.waits));
  // Only a live turn, or one waiting on them, counts its workers: an earlier turn's header never hears their ticks.
  const thread = useThreadId();
  const { activeCount, pausedCount, lastHeard } = workHeaderStats(useFamilyRows(live || waiting ? thread : undefined), thread ?? "");
  const heard = Math.max(turn.heardAt ?? turn.endedAt ?? now, lastHeard);
  const label = workHeaderWords(turn, work, now, activeCount, pausedCount, heard, fold, waiting);
  const shimmer = waitsOnWorkers(fold, waiting, activeCount, pausedCount) && "shimmer";
  if (open === null) {
    return (
      <p className={RULE}>
        <span className={cx(LABEL, shimmer)}>{label}</span>
      </p>
    );
  }
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => onToggle(toggleKey ?? fold?.id ?? workKey(turn.id))}
      className={cx(RULE, "group cursor-pointer gap-1 rounded-control text-start focus-visible:focus-ring")}
    >
      <span className={cx(LABEL, "transition-colors group-hover:text-foreground group-focus-visible:text-foreground", shimmer)}>{label}</span>
      <span className="flex shrink-0 text-faint-foreground">
        <Chevron always small />
      </span>
    </button>
  );
}

/** The memory refreshes of a turn's work, one row under its header: opened, when each came and what the agent was at, which goes there. */
export function RefreshesRow({ keep, refreshes, partial }: { keep: string; refreshes: readonly Refresh[]; partial?: boolean }) {
  const [open, setOpen] = useKept(keep);
  const session = useContext(SessionOfThread)?.id;
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex min-w-0 flex-col pt-3">
      <CollapsibleTrigger className={cx(ROW, TOGGLE)}>
        <StepIcon icon={TextShorterConcise} />
        <Words verb={REFRESHED} object={refreshCount(refreshes.length, partial)} />
        <Chevron />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className={STEPS}>
          {refreshes.map(({ id, at, during, row }) => {
            const words: ReactNode = (
              <>
                {at && <span className="shrink-0 text-row-object tabular-nums">{sentAt(at)}</span>}
                {during && <span className="min-w-0 truncate">{during}</span>}
              </>
            );
            const n = row?.n;
            if (session && n !== undefined) return <button key={id} type="button" onClick={() => showRow(session, n)} className={cx(ROW, TOGGLE)}>{words}</button>;
            return at || during ? <p key={id} className={ROW}>{words}</p> : null;
          })}
          <p className="text-sm leading-5.25 text-row-object">{REFRESHED_NOTE}</p>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** The header of a turn on its way, there with its message so no line shows first [D85]; its clock starts with Rust's turn. */
export const PendingHeader = ({ cid }: { cid: string }) => <WorkHeader turn={{ id: cid, status: "running", startedAt: Infinity, endedAt: null }} work={undefined} open={null} onToggle={() => {}} />;

/**
 * Steps that came one after another, as one row saying what they did: "Read Calculator's window and listed Brigadier
 * sessions", with the first kind's icon [D697, D755]. While they go, the same row says the running one, or that the
 * agent thinks (useGroupRow), each change in place. `wait`: no step yet, so nothing to open.
 */
export function GroupRow({ item, turn, meta: { verb, what, kind, mcp, uses, mark, counts, live, wait }, open, onToggle }: { item: Group; turn: Turn | undefined; meta: GroupMeta; open: boolean; onToggle: (id: string) => void }) {
  return (
    <LiveTurn value={isLive(turn) ? item.turnId : undefined}>
      <button type="button" disabled={wait} aria-expanded={wait ? undefined : open} onClick={() => onToggle(item.id)} className={cx(ROW, !wait && TOGGLE)}>
        {/* Only MCP tools: the MCP glyph, as their own rows [D666]; only thoughts, the thought's. */}
        {mark ? <SwapIcon name="mark" live={live} late={wait}><WorkingMark /></SwapIcon> : <StepIcon live={live} kind={kind} icon={!kind ? Lightbulb : uses ? SURFACE_ICONS[uses] : mcp ? Mcp : undefined} />}
        <Words verb={verb} object={what} live={live} counts={counts} late={wait} />
        {!wait && <Chevron />}
      </button>
    </LiveTurn>
  );
}

/** A thought's line: its heading or first words, opening to the whole thought [D752]. */
export function ThoughtRow({ item }: { item: Extract<Item, { kind: "reasoning" }> }) {
  const words = thoughtTitle(item);
  // A thought the CLI sent without its words (Claude's) has nothing to open.
  if (!item.text.trim())
    return (
      <div className={ROW}>
        <StepIcon icon={Lightbulb} />
        <Words verb={words} />
      </div>
    );
  return (
    <OpeningRow keep={item.id} detail={<div className="ps-6"><AnswerRefs text={item.text} done><Markdown text={item.text} keep={item.id} /></AnswerRefs></div>}>
      <StepIcon icon={Lightbulb} />
      <Words verb={words} />
    </OpeningRow>
  );
}

/**
 * A block's last line, one through all its turns so its mark and word never start again: its turn's live line (`line`),
 * then, with none running, the same with what it waits on, or that alone once nothing it waits on works.
 */
export function LastLine({ line, turn, row }: { line: ReturnType<typeof liveLine>; turn: Turn | undefined; row: Row | undefined }) {
  const waits = line ? undefined : turn?.waits;
  const rows = useFamilyRows(waits?.workers ? row?.id : undefined);
  const words = idleWords(waits && turn, row, rows, useSecond(Boolean(waits?.jobs)));
  if (!line && words === null) return null;
  if (waits?.you) return <p className="max-w-full truncate text-sm leading-5.25 text-muted-foreground tabular-nums">{words}</p>;
  return <LiveLine line={line ?? "thinking"} turn={turn?.id} block={turn && headOf(turn)} waits={words} />;
}

const WORKING = {
  live: "shimmer",
  stalled: "text-muted-foreground",
  interrupted: "text-muted-foreground",
  disconnected: "text-muted-foreground",
} as const;

/**
 * A turn's live status under its rows. Only `live` moves: its motion claims the work is proven live.
 * `stalled`, `interrupted` and `disconnected` are muted and still, their words saying which; they switch at once.
 * `disconnected` names the last state known, whatever it was ("Unknown · last seen stalled 12s ago").
 */
export function WorkingLine({ state, children }: { state: keyof typeof WORKING; children: string }) {
  return (
    <p role="status" className="flex min-w-0 items-center gap-2">
      {/* Keyed by its words: each new line starts the sweep again. */}
      <span key={state === "live" ? children : undefined} className={cx("w-fit max-w-full truncate text-sm leading-5.25", WORKING[state])}>
        {children}
      </span>
    </p>
  );
}
