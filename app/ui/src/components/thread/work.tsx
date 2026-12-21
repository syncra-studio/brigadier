import { Lightbulb, Mcp } from "../../icons";
import type { Item, Turn, Work, WorkFold } from "../../thread/item";
import type { Group } from "../../thread/lines";
import { workHeaderWords } from "../../../../shared/words";
import { groupRowMeta, thoughtTitle } from "../../../../shared/thread-rows";
import { cx } from "../cx";
import { Markdown } from "../../thread/markdown";
import { AnswerRefs } from "../../thread/refs";
import { Chevron, OpeningRow, ROW, StepIcon, TOGGLE, Words } from "./activity-row";

const RULE = "flex w-fit max-w-full items-center";
// One line at any width: a ticking label that wraps would change the row's height every second.
const LABEL = "min-w-0 truncate text-sm leading-5.25 text-faint-foreground tabular-nums";

/** How a turn that ended before any step went: "Stopped after 12s", "Worked for 3s · 1 denied". */
export function WorkHeader({ turn, work, fold }: { turn: Turn; work: Work | undefined; fold?: WorkFold }) {
  return (
    <p className={RULE}>
      <span className={LABEL}>{workHeaderWords(turn, work, turn.endedAt ?? Date.now(), 0, 0, 0, fold)}</span>
    </p>
  );
}

/**
 * Steps that came one after another, as one row saying what they did: "Read Calculator's window and listed Brigadier
 * sessions", with the first kind's icon [D697, D755]. It says only steps that ended; a running one draws under it (GroupLine).
 */
export function GroupRow({ item, members, open, onToggle }: { item: Group; members: readonly Item[]; open: boolean; onToggle: (id: string) => void }) {
  const { words, kind, mcp } = groupRowMeta(members);
  return (
    <button type="button" aria-expanded={open} onClick={() => onToggle(item.id)} className={cx(ROW, TOGGLE)}>
      {/* Only MCP tools: the MCP glyph, as their own rows [D666]; only thoughts, the thought's. */}
      <StepIcon kind={kind} icon={!kind ? Lightbulb : mcp ? Mcp : undefined} />
      <Words verb={words} />
      <Chevron />
    </button>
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
